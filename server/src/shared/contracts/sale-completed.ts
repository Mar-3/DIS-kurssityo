/** Versioned cross-module event; product IDs are stable Inventory-owned IDs. */
export interface SaleCompletedEvent {
  readonly eventId: string;
  readonly schemaVersion: 1;
  readonly saleId: string;
  readonly occurredAt: string;
  readonly items: readonly { readonly productId: string; readonly quantity: number }[];
}
