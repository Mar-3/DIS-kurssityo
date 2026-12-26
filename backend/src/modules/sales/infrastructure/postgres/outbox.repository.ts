import type { SqlExecutor } from "../../../../shared/database/postgres.js";
import type { ClaimedSaleEvent, OutboxRepository } from "../../application/ports.js";
import type { SaleCompletedEvent } from "../../domain/models.js";

export class PostgresOutboxRepository implements OutboxRepository {
  constructor(private readonly db: SqlExecutor) {}

  async append(event: SaleCompletedEvent): Promise<void> {
    await this.db.query(
      `INSERT INTO app.salesoutbox (eventid, orderid, eventtype, schemaversion, payload)
       VALUES ($1, $2, 'sales.sale-completed', $3, $4::jsonb)
       ON CONFLICT (eventid) DO NOTHING`,
      [event.eventId, event.saleId, event.schemaVersion, JSON.stringify(event)],
    );
  }

  async claimDue(now: string, limit: number): Promise<readonly ClaimedSaleEvent[]> {
    const result = await this.db.query<{ payload: SaleCompletedEvent; attempts: number }>(
      `UPDATE app.salesoutbox o
          SET status = 'in_flight', attempts = o.attempts + 1, leaseuntil = $1::timestamptz + interval '60 seconds'
        WHERE o.eventid IN (
              SELECT eventid FROM app.salesoutbox
               WHERE (status = 'pending' AND availableat <= $1::timestamptz)
                  OR (status = 'in_flight' AND leaseuntil <= $1::timestamptz)
               ORDER BY availableat, createdat
               LIMIT $2
               FOR UPDATE SKIP LOCKED)
        RETURNING o.payload, o.attempts`,
      [now, limit],
    );
    return result.rows.map((row) => ({ event: toEvent(row.payload), attempts: Number(row.attempts) }));
  }

  async listUndelivered(limit: number): Promise<readonly SaleCompletedEvent[]> {
    const result = await this.db.query<{ payload: SaleCompletedEvent }>(
      "SELECT payload FROM app.salesoutbox WHERE status IN ('pending', 'in_flight') ORDER BY createdat LIMIT $1",
      [limit],
    );
    return result.rows.map((row) => toEvent(row.payload));
  }

  async markDelivered(eventId: string): Promise<void> {
    await this.db.query(
      "UPDATE app.salesoutbox SET status = 'delivered', deliveredat = now(), leaseuntil = NULL WHERE eventid = $1 AND status <> 'delivered'",
      [eventId],
    );
  }

  async recordFailure(eventId: string, errorCode: string, nextAttemptAt: string): Promise<void> {
    await this.db.query(
      `UPDATE app.salesoutbox SET status = 'pending', availableat = $2, lasterrorcode = left($3, 100), leaseuntil = NULL
        WHERE eventid = $1 AND status = 'in_flight'`,
      [eventId, nextAttemptAt, errorCode],
    );
  }
}

/** JSONB does not keep key order, but Inventory fingerprints the serialized items: rebuild the original order. */
function toEvent(payload: SaleCompletedEvent): SaleCompletedEvent {
  return {
    eventId: payload.eventId,
    schemaVersion: payload.schemaVersion,
    saleId: payload.saleId,
    occurredAt: payload.occurredAt,
    items: payload.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
  };
}
