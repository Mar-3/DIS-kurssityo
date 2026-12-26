import type { PostgresDatabase } from "../../../../shared/database/postgres.js";
import type { OutboxRepository } from "../../application/ports.js";
import type { SaleCompletedEvent } from "../../domain/models.js";

export class PostgresOutboxRepository implements OutboxRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async append(event: SaleCompletedEvent): Promise<void> {
    await this.db.query(
      `INSERT INTO app.salesoutbox (eventid, orderid, eventtype, schemaversion, payload)
       VALUES ($1, $2, 'sales.sale-completed', $3, $4::jsonb)
       ON CONFLICT (eventid) DO NOTHING`,
      [event.eventId, event.saleId, event.schemaVersion, JSON.stringify(event)],
    );
  }
}
