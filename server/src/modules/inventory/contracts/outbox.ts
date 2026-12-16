import type { CatalogProductChangedEvent } from "./events.js";

export type InventoryOutboxState = "pending" | "in_flight" | "published" | "dead_letter";

export interface InventoryOutboxRecord {
  readonly event: CatalogProductChangedEvent;
  readonly state: InventoryOutboxState;
  readonly attempts: number;
  readonly createdAt: string;
  readonly nextAttemptAt: string;
  readonly leaseUntil?: string;
  readonly lastErrorCode?: string;
}

/**
 * Persistence port for catalog publication intent. PostgreSQL must enqueue the
 * event in the same transaction as the catalog mutation; the memory adapter
 * cannot provide that durability guarantee.
 */
export interface InventoryOutboxRepository {
  enqueue(event: CatalogProductChangedEvent, createdAt: string): Promise<void>;
  claimDue(now: string, limit: number): Promise<readonly InventoryOutboxRecord[]>;
  markPublished(eventId: string): Promise<void>;
  recordFailure(eventId: string, errorCode: string, nextAttemptAt: string, maxAttempts: number): Promise<void>;
}
