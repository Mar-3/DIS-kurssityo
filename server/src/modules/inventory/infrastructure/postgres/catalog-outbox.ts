import { ConflictError } from "../../../../shared/errors/app-error.js";
import type { PostgresDatabase } from "../../../../shared/database/postgres.js";
import type { CatalogProductChangedEvent } from "../../contracts/events.js";
import type { InventoryOutboxRecord, InventoryOutboxRepository, InventoryOutboxState } from "../../contracts/outbox.js";

const LEASE_SECONDS = 60;

/**
 * app.catalogoutbox. Rows are normally inserted by PostgresInventoryRepository in the
 * same transaction as the product change; this class claims and settles them.
 * Claiming uses FOR UPDATE SKIP LOCKED, so several workers never take the same event,
 * and an expired lease (worker crashed mid-publish) makes the event due again.
 */
export class PostgresCatalogOutbox implements InventoryOutboxRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async enqueue(event: CatalogProductChangedEvent, createdAt: string): Promise<void> {
    const inserted = await this.db.query(
      `INSERT INTO app.catalogoutbox (eventid, productid, productversion, payload, createdat, availableat)
       VALUES ($1, $2, $3, $4, $5, $5) ON CONFLICT (eventid) DO NOTHING`,
      [event.eventId, event.productId, event.productVersion, JSON.stringify(event), createdAt],
    );
    if (inserted.rowCount) return;
    const prior = await this.db.query<{ payload: CatalogProductChangedEvent }>("SELECT payload FROM app.catalogoutbox WHERE eventid = $1", [event.eventId]);
    if (JSON.stringify(prior.rows[0]?.payload) !== JSON.stringify(event)) {
      throw new ConflictError("The outbox event ID was reused with a different payload.");
    }
  }

  async claimDue(now: string, limit: number): Promise<readonly InventoryOutboxRecord[]> {
    const result = await this.db.query(
      `UPDATE app.catalogoutbox o
          SET status = 'in_flight', attempts = o.attempts + 1, leaseuntil = $1::timestamptz + make_interval(secs => $3)
        WHERE o.eventid IN (
              SELECT eventid FROM app.catalogoutbox
               WHERE (status = 'pending' AND availableat <= $1::timestamptz)
                  OR (status = 'in_flight' AND leaseuntil <= $1::timestamptz)
               ORDER BY availableat, createdat
               LIMIT $2
               FOR UPDATE SKIP LOCKED)
        RETURNING o.*`,
      [now, Math.max(0, limit), LEASE_SECONDS],
    );
    return result.rows
      .map(mapRecord)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async markPublished(eventId: string): Promise<void> {
    await this.db.query(
      "UPDATE app.catalogoutbox SET status = 'published', deliveredat = now(), leaseuntil = NULL WHERE eventid = $1",
      [eventId],
    );
  }

  async recordFailure(eventId: string, errorCode: string, nextAttemptAt: string, maxAttempts: number): Promise<void> {
    await this.db.query(
      `UPDATE app.catalogoutbox
          SET status = CASE WHEN attempts >= $4 THEN 'dead_letter' ELSE 'pending' END,
              availableat = $2, lasterrorcode = left($3, 100), leaseuntil = NULL
        WHERE eventid = $1`,
      [eventId, nextAttemptAt, errorCode, maxAttempts],
    );
  }
}

function mapRecord(row: Record<string, unknown>): InventoryOutboxRecord {
  const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString());
  return {
    event: row.payload as CatalogProductChangedEvent,
    state: row.status as InventoryOutboxState,
    attempts: Number(row.attempts),
    createdAt: iso(row.createdat),
    nextAttemptAt: iso(row.availableat),
    ...(row.leaseuntil ? { leaseUntil: iso(row.leaseuntil) } : {}),
    ...(row.lasterrorcode ? { lastErrorCode: String(row.lasterrorcode) } : {}),
  };
}
