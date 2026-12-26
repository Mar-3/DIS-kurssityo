import { pgConstraint, pgErrorCode, type SqlExecutor } from "../../../../shared/database/postgres.js";
import { ConflictError, NotFoundError } from "../../../../shared/errors/app-error.js";
import type { ReceiptRepository } from "../../application/ports.js";
import type { Receipt } from "../../domain/models.js";
import { isUuid } from "./uuid.js";

type Row = Record<string, unknown>;

const RECEIPT_COLUMNS = `
  r.id, r.orderid, r.paymentid, r.receiptnumber, r.currency, r.totalminor, r.issuedat, r.snapshot,
  (SELECT jsonb_object_agg(i.productean, i.productid::text) FROM app.orderitem i WHERE i.orderid = r.orderid) AS productids`;

/**
 * Sales-owned PostgreSQL adapter for receipts.
 */
export class PostgresReceiptRepository implements ReceiptRepository {
  constructor(private readonly db: SqlExecutor) {}

  async create(receipt: Receipt): Promise<void> {
    await this.db.query(`INSERT INTO app.receipt (id, orderid, paymentid, receiptnumber, currency,
                                          totalminor, issuedat, snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [receipt.id, receipt.orderId, receipt.paymentId, receipt.receiptNumber, receipt.currency,
       receipt.totalMinor, receipt.issuedAt, JSON.stringify(receipt)]).catch(uniqueConflict({
      receipt_receiptnumber_key: "A receipt with this number already exists.",
    }));
  }

  async findByOrderId(orderId: string): Promise<Receipt | null> {
    if (!isUuid(orderId)) return null;
    const result = await this.db.query(
      `SELECT ${RECEIPT_COLUMNS} FROM app.receipt r WHERE r.orderid = $1`,
      [orderId],
    );
    return result.rows[0] ? mapReceipt(result.rows[0]) : null;
  }

  async list(): Promise<Receipt[]> {
    const result = await this.db.query(
      `SELECT ${RECEIPT_COLUMNS} FROM app.receipt r ORDER BY r.issuedat DESC`,
    );
    return result.rows.map(mapReceipt);
  }
}

function pgToIso(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapReceipt(row: Row): Receipt {
  const snapshot = row.snapshot as Receipt | string;
  const parsed = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;
  // Snapshots written before items carried a product ID get it from the order lines.
  const productIds = (row.productids ?? {}) as Record<string, string>;
  return {
    id: String(row.id),
    orderId: String(row.orderid),
    paymentId: String(row.paymentid),
    receiptNumber: String(row.receiptnumber),
    currency: String(row.currency),
    totalMinor: Number(row.totalminor),
    issuedAt: pgToIso(row.issuedat) ?? "",
    customerId: parsed.customerId ? String(parsed.customerId) : String(row.orderid),
    employeeId: parsed.employeeId ? String(parsed.employeeId) : "",
    paymentMethod: parsed.paymentMethod ?? "cash",
    items: Array.isArray(parsed.items)
      ? parsed.items.map((item: Receipt["items"][number]) => ({ ...item, productId: item.productId ?? productIds[item.productEan] ?? "" }))
      : [],
  };
}

function uniqueConflict(messages: Readonly<Record<string, string>>) {
  return (error: unknown): never => {
    const constraint = pgConstraint(error);
    if (pgErrorCode(error) === "23505" && constraint && messages[constraint]) throw new ConflictError(messages[constraint]);
    throw error;
  };
}
