import { pgConstraint, pgErrorCode, type SqlExecutor } from "../../../../shared/database/postgres.js";
import { ConflictError, NotFoundError } from "../../../../shared/errors/app-error.js";
import type { PaymentRepository } from "../../application/ports.js";
import type { Payment } from "../../domain/models.js";
import { isUuid } from "./uuid.js";

type Row = Record<string, unknown>;

const PAYMENT_COLUMNS = `
  p.id, p.orderid, p.method, p.status, p.amountminor, p.currency,
  p.providerreference, p.providereventid, p.idempotencyscope, p.idempotencykey,
  p.requestfingerprint, p.amountreceivedminor, p.changeminor, p.createdat, p.updatedat`;

/**
 * Sales-owned PostgreSQL adapter for payments.
 */
export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly db: SqlExecutor) {}

  async create(payment: Payment): Promise<void> {
    await this.db.query(`INSERT INTO app.payment (id, orderid, method, status, amountminor, currency,
                                          providerreference, providereventid, amountreceivedminor, changeminor,
                                          idempotencyscope, idempotencykey, requestfingerprint, createdat, updatedat)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9, $10, $11, $12, $13, $14)`,
      [payment.id, payment.orderId, payment.method, payment.status, payment.amountMinor, payment.currency,
       payment.providerReference ?? null, payment.amountReceivedMinor ?? null, payment.changeMinor ?? null,
       payment.idempotencyScope, payment.idempotencyKey, payment.requestFingerprint,
       payment.createdAt, payment.updatedAt]).catch(uniqueConflict({
      payment_idempotencyscope_idempotencykey_key: "The idempotency key was already used for a different payment.",
      payment_providereventid_key: "A payment with this provider event ID already exists.",
    }));
  }

  async save(payment: Payment): Promise<void> {
    const result = await this.db.query(
      `UPDATE app.payment
       SET status = $2, amountminor = $3, providerreference = $4,
           amountreceivedminor = $5, changeminor = $6, updatedat = $7
       WHERE id = $1`,
      [payment.id, payment.status, payment.amountMinor, payment.providerReference ?? null,
       payment.amountReceivedMinor ?? null, payment.changeMinor ?? null, payment.updatedAt],
    );
    if (!result.rowCount) throw new NotFoundError(`Payment ${payment.id} not found.`);
  }

  async findById(paymentId: string): Promise<Payment | null> {
    if (!isUuid(paymentId)) return null;
    const result = await this.db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM app.payment p WHERE p.id = $1`,
      [paymentId],
    );
    return result.rows[0] ? mapPayment(result.rows[0]) : null;
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    if (!isUuid(orderId)) return [];
    const result = await this.db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM app.payment p WHERE p.orderid = $1 ORDER BY p.createdat`,
      [orderId],
    );
    return result.rows.map(mapPayment);
  }

  async findByIdempotencyKey(scope: string, key: string): Promise<Payment | null> {
    const result = await this.db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM app.payment p
       WHERE p.idempotencyscope = $1 AND p.idempotencykey = $2`,
      [scope, key],
    );
    return result.rows[0] ? mapPayment(result.rows[0]) : null;
  }
}

function pgToIso(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapPayment(row: Row): Payment {
  return {
    id: String(row.id),
    orderId: String(row.orderid),
    method: row.method as Payment["method"],
    status: row.status as Payment["status"],
    amountMinor: Number(row.amountminor),
    currency: String(row.currency),
    ...(row.providerreference ? { providerReference: String(row.providerreference) } : {}),
    ...(row.amountreceivedminor == null ? {} : { amountReceivedMinor: Number(row.amountreceivedminor) }),
    ...(row.changeminor == null ? {} : { changeMinor: Number(row.changeminor) }),
    idempotencyScope: String(row.idempotencyscope),
    idempotencyKey: String(row.idempotencykey),
    requestFingerprint: String(row.requestfingerprint),
    createdAt: pgToIso(row.createdat) ?? "",
    updatedAt: pgToIso(row.updatedat) ?? "",
  };
}

function uniqueConflict(messages: Readonly<Record<string, string>>) {
  return (error: unknown): never => {
    const constraint = pgConstraint(error);
    if (pgErrorCode(error) === "23505" && constraint && messages[constraint]) throw new ConflictError(messages[constraint]);
    throw error;
  };
}
