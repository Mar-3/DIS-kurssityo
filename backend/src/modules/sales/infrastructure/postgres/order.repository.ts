import { pgConstraint, pgErrorCode, type SqlExecutor, type SqlClient } from "../../../../shared/database/postgres.js";
import { ConflictError, NotFoundError } from "../../../../shared/errors/app-error.js";
import type { OrderRepository } from "../../application/ports.js";
import type { CustomerOrder, Id, OrderItem } from "../../domain/models.js";
import { isUuid } from "./uuid.js";

type Row = Record<string, unknown>;
type Queryable = Pick<SqlClient, "query">;

const ORDER_COLUMNS = `
  o.id, o.cartid, o.customerid, o.employeeid, o.roleid, o.status, o.currency,
  o.subtotalminor, o.totalminor, o.idempotencykey, o.requestfingerprint,
  o.createdat, o.paidat, o.completedat`;

const ITEM_COLUMNS = `
  i.id, i.orderid, i.productid, i.productean, i.productname, i.quantity,
  i.unitpriceminor, i.linetotalminor, i.currency`;

/**
 * Sales-owned PostgreSQL adapter for orders and order items.
 * Order creation and item insertion run in a single transaction.
 */
export class PostgresOrderRepository implements OrderRepository {
  constructor(private readonly db: SqlExecutor) {}

  async create(order: CustomerOrder): Promise<void> {
    await this.db.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO app.customerorder (id, cartid, customerid, employeeid, roleid, status, currency,
                                        subtotalminor, totalminor, idempotencykey, requestfingerprint,
                                        createdat, paidat, completedat, customerrecordid)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                 (SELECT id FROM app.customer WHERE id = $15::bigint))`,
        [order.id, order.cartId, order.customerId, order.employeeId, null,
         order.status, order.currency, order.subtotalMinor, order.totalMinor, order.idempotencyKey,
         order.requestFingerprint, order.createdAt, order.paidAt ?? null, order.completedAt ?? null, customerRecordId(order.customerId)],
      ).catch(uniqueConflict({
        customerorder_employeeid_idempotencykey_key: "The idempotency key was already used for a different order.",
        customerorder_one_per_cart_uq: "An order was already created from this cart.",
      }));

      if (!inserted.rowCount) return;

      for (const item of order.items) {
        await client.query(
          `INSERT INTO app.orderitem (id, orderid, productid, productean, productname, quantity,
                                      unitpriceminor, linetotalminor, currency)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [item.id, order.id, item.productId, item.productEan, item.productName, item.quantity,
           item.unitPriceMinor, item.lineTotalMinor, order.currency],
        );
      }
    });
  }

  async save(order: CustomerOrder): Promise<void> {
    await this.db.transaction(async (client) => {
      const result = await client.query(
        `UPDATE app.customerorder
         SET status = $2, paidat = $3, completedat = $4
         WHERE id = $1`,
        [order.id, order.status, order.paidAt ?? null, order.completedAt ?? null],
      );
      if (!result.rowCount) throw new NotFoundError(`Order ${order.id} not found.`);
    });
  }

  async findById(orderId: Id): Promise<CustomerOrder | null> {
    if (!isUuid(orderId)) return null;
    const result = await this.db.query(
      `SELECT ${ORDER_COLUMNS} FROM app.customerorder o WHERE o.id = $1`,
      [orderId],
    );
    if (!result.rows[0]) return null;
    const currency = String(result.rows[0].currency);
    const items = await this.loadOrderItems(orderId, currency);
    return mapOrder(result.rows[0], items);
  }

  async findByIdempotencyKey(scope: string, key: string): Promise<CustomerOrder | null> {
    const result = await this.db.query(
      `SELECT ${ORDER_COLUMNS} FROM app.customerorder o
       WHERE o.employeeid = $1 AND o.idempotencykey = $2`,
      [scope, key],
    );
    if (!result.rows[0]) return null;
    const currency = String(result.rows[0].currency);
    const items = await this.loadOrderItems(String(result.rows[0].id), currency);
    return mapOrder(result.rows[0], items);
  }

  async findUnpaidCreatedBefore(cutoff: string, limit: number): Promise<readonly Id[]> {
    const result = await this.db.query(
      `SELECT o.id FROM app.customerorder o
       WHERE o.status = 'pending_payment' AND o.createdat < $1
         AND NOT EXISTS (SELECT 1 FROM app.payment p WHERE p.orderid = o.id AND p.status IN ('pending', 'processing'))
       ORDER BY o.createdat LIMIT $2`,
      [cutoff, limit],
    );
    return result.rows.map((row: Row) => String(row.id));
  }

  async findAwaitingCard(productIds: readonly Id[], limit: number) {
    const result = await this.db.query<{ id: string; items: Array<{ productId: string; quantity: number }> }>(
      `SELECT o.id, json_agg(json_build_object('productId', i.productid::text, 'quantity', i.quantity)) AS items
         FROM app.customerorder o
         JOIN app.orderitem i ON i.orderid = o.id
        WHERE o.status = 'pending_payment'
          AND o.id IN (SELECT orderid FROM app.payment WHERE status IN ('pending', 'processing'))
        GROUP BY o.id
       HAVING bool_or(i.productid = ANY($1::bigint[]))
        ORDER BY o.createdat LIMIT $2`,
      [productIds, limit],
    );
    return result.rows.map((row) => ({ orderId: row.id, items: row.items }));
  }

  private async loadOrderItems(orderId: Id, currency: string): Promise<OrderItem[]> {
    const result = await this.db.query(
      `SELECT ${ITEM_COLUMNS} FROM app.orderitem i WHERE i.orderid = $1 ORDER BY i.id`,
      [orderId],
    );
    return result.rows.map((row: Row) => ({
      id: String(row.id),
      orderId: String(row.orderid),
      productId: String(row.productid),
      productEan: String(row.productean),
      productName: String(row.productname),
      quantity: Number(row.quantity),
      unitPriceMinor: Number(row.unitpriceminor),
      lineTotalMinor: Number(row.linetotalminor),
      currency,
    }));
  }
}

/** The cashier may enter a customer number; other references, such as "walk-in", stay unlinked. */
function customerRecordId(customerId: string): string | null {
  const value = customerId.trim();
  return /^[1-9]\d{0,17}$/.test(value) ? value : null;
}

function pgToIso(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapOrder(row: Row, items: OrderItem[]): CustomerOrder {
  return {
    id: String(row.id),
    cartId: String(row.cartid),
    customerId: String(row.customerid),
    employeeId: String(row.employeeid),
    status: row.status as CustomerOrder["status"],
    items,
    currency: String(row.currency),
    subtotalMinor: Number(row.subtotalminor),
    totalMinor: Number(row.totalminor),
    idempotencyKey: String(row.idempotencykey),
    requestFingerprint: String(row.requestfingerprint),
    createdAt: pgToIso(row.createdat) ?? "",
    ...(row.paidat ? { paidAt: pgToIso(row.paidat) ?? "" } : {}),
    ...(row.completedat ? { completedAt: pgToIso(row.completedat) ?? "" } : {}),
  };
}

function uniqueConflict(messages: Readonly<Record<string, string>>) {
  return (error: unknown): never => {
    const constraint = pgConstraint(error);
    if (pgErrorCode(error) === "23505" && constraint && messages[constraint]) throw new ConflictError(messages[constraint]);
    throw error;
  };
}
