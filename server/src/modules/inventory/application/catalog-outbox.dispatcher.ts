import type { CatalogChangePublisher } from "../contracts/events.js";
import type { InventoryOutboxRepository } from "../contracts/outbox.js";

export class CatalogOutboxDispatcher {
  constructor(
    private readonly outbox: InventoryOutboxRepository,
    private readonly publisher: CatalogChangePublisher,
    private readonly now: () => Date = () => new Date(),
    private readonly maxAttempts = 8,
  ) {}

  async dispatchBatch(limit = 50): Promise<{ readonly published: number; readonly deferred: number }> {
    const claimed = await this.outbox.claimDue(this.now().toISOString(), limit);
    let published = 0;
    let deferred = 0;
    for (const record of claimed) {
      try {
        await this.publisher.publish(record.event);
        await this.outbox.markPublished(record.event.eventId);
        published += 1;
      } catch (error) {
        const delayMs = Math.min(60_000 * 2 ** Math.max(0, record.attempts - 1), 3_600_000);
        const nextAttemptAt = new Date(this.now().getTime() + delayMs).toISOString();
        const errorCode = error instanceof Error ? error.name : "UNKNOWN_ERROR";
        await this.outbox.recordFailure(record.event.eventId, errorCode, nextAttemptAt, this.maxAttempts);
        deferred += 1;
      }
    }
    return { published, deferred };
  }
}
