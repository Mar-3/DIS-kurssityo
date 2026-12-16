import { ValidationError } from "../../../shared/errors/app-error.js";
import type { InventoryRepository } from "./ports.js";
import type { SaleCompletedEvent } from "../contracts/events.js";

/** Handles the Sales module event through an application port, never a Sales database. */
export class SaleCompletedConsumer {
  constructor(private readonly repository: InventoryRepository) {}

  consume(event: SaleCompletedEvent) {
    if (event.schemaVersion !== 1 || !event.eventId.trim() || !event.saleId.trim() || !Number.isFinite(Date.parse(event.occurredAt))) {
      throw new ValidationError([{ field: "event", issue: "The completed-sale event is malformed or unsupported." }]);
    }
    return this.repository.applySaleCompleted({
      eventId: event.eventId,
      saleId: event.saleId,
      occurredAt: new Date(event.occurredAt).toISOString(),
      items: event.items,
    });
  }
}
