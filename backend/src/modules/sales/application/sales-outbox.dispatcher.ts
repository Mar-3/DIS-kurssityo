import type { Clock, InventorySalesPort, OutboxRepository } from "./ports.js";

export interface FailedSaleDelivery {
  readonly eventId: string;
  readonly attempts: number;
  readonly errorName: string;
}

/**
 * Delivers sales that Inventory has not acknowledged yet. Inventory deduplicates by event ID, so
 * repeats are safe. Events are retried until accepted (at least once a minute), never dropped: a sale that
 * Inventory refuses for missing stock is applied once the stock is corrected.
 */
export class SalesOutboxDispatcher {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly inventory: InventorySalesPort,
    private readonly clock: Clock = { now: () => new Date() },
  ) {}

  async dispatchBatch(limit = 50): Promise<{ readonly delivered: number; readonly failed: readonly FailedSaleDelivery[] }> {
    let delivered = 0;
    const failed: FailedSaleDelivery[] = [];
    for (const { event, attempts } of await this.outbox.claimDue(this.clock.now().toISOString(), limit)) {
      try {
        await this.inventory.publish(event);
        await this.outbox.markDelivered(event.eventId);
        delivered += 1;
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "UNKNOWN_ERROR";
        const delayMs = Math.min(5_000 * 2 ** (attempts - 1), 60_000);
        await this.outbox.recordFailure(event.eventId, errorName, new Date(this.clock.now().getTime() + delayMs).toISOString());
        failed.push({ eventId: event.eventId, attempts, errorName });
      }
    }
    return { delivered, failed };
  }
}
