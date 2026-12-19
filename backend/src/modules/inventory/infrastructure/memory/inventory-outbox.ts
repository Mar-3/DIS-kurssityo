import type { CatalogProductChangedEvent } from "../../contracts/events.js";
import type { InventoryOutboxRecord, InventoryOutboxRepository } from "../../contracts/outbox.js";
import { ConflictError } from "../../../../shared/errors/app-error.js";

/** Volatile fake only; restart loses pending events and it is not transactional with products. */
export class InMemoryInventoryOutbox implements InventoryOutboxRepository {
  private readonly records = new Map<string, InventoryOutboxRecord>();

  async enqueue(event: CatalogProductChangedEvent, createdAt: string): Promise<void> {
    const prior = this.records.get(event.eventId);
    if (prior) {
      if (JSON.stringify(prior.event) !== JSON.stringify(event)) throw new ConflictError("The outbox event ID was reused with a different payload.");
      return;
    }
    this.records.set(event.eventId, {
      event,
      state: "pending",
      attempts: 0,
      createdAt,
      nextAttemptAt: createdAt,
    });
  }

  async claimDue(now: string, limit: number): Promise<readonly InventoryOutboxRecord[]> {
    const due = [...this.records.values()]
      .filter((record) => (record.state === "pending" && record.nextAttemptAt <= now)
        || (record.state === "in_flight" && record.leaseUntil !== undefined && record.leaseUntil <= now))
      .slice(0, Math.max(0, limit));
    const leaseUntil = new Date(Date.parse(now) + 60_000).toISOString();
    for (const record of due) {
      this.records.set(record.event.eventId, {
        ...record,
        state: "in_flight",
        attempts: record.attempts + 1,
        leaseUntil,
      });
    }
    return due.map((record) => ({ ...record, state: "in_flight", attempts: record.attempts + 1, leaseUntil }));
  }

  async markPublished(eventId: string): Promise<void> {
    const current = this.records.get(eventId);
    if (current) {
      const { leaseUntil: _leaseUntil, ...record } = current;
      this.records.set(eventId, { ...record, state: "published" });
    }
  }

  async recordFailure(eventId: string, errorCode: string, nextAttemptAt: string, maxAttempts: number): Promise<void> {
    const current = this.records.get(eventId);
    if (!current) return;
    const { leaseUntil: _leaseUntil, ...record } = current;
    this.records.set(eventId, {
      ...record,
      state: current.attempts >= maxAttempts ? "dead_letter" : "pending",
      nextAttemptAt,
      lastErrorCode: errorCode,
    });
  }

  snapshot(): readonly InventoryOutboxRecord[] {
    return [...this.records.values()];
  }
}
