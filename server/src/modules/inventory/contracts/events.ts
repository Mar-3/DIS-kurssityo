import type { CurrencyCode, InventoryId, Product, WarehouseReceiptSummary } from "../domain/models.js";

export interface CatalogProductChangedEvent {
  readonly eventId: InventoryId;
  readonly schemaVersion: 1;
  readonly productId: InventoryId;
  readonly productVersion: number;
  readonly changedAt: string;
  readonly product: {
    readonly id: InventoryId;
    readonly name: string;
    readonly ean: string;
    readonly active: boolean;
    readonly salePriceMinor: number;
    readonly currency: CurrencyCode;
  };
}

export function toCatalogProductChangedEvent(eventId: string, product: Product): CatalogProductChangedEvent {
  return {
    eventId,
    schemaVersion: 1,
    productId: product.id,
    productVersion: product.version,
    changedAt: product.updatedAt,
    product: {
      id: product.id,
      name: product.name,
      ean: product.ean,
      active: product.active,
      salePriceMinor: product.pricing.salePriceMinor,
      currency: product.pricing.currency,
    },
  };
}

/** Inventory-to-Sales publication port. Production transport is configured later. */
export interface CatalogChangePublisher {
  publish(event: CatalogProductChangedEvent): Promise<void>;
}

export interface SaleCompletedEvent {
  readonly eventId: InventoryId;
  readonly schemaVersion: 1;
  readonly saleId: InventoryId;
  readonly occurredAt: string;
  readonly items: readonly { readonly productId: InventoryId; readonly quantity: number }[];
}

export interface InventoryAuditEvent {
  readonly eventId: InventoryId;
  readonly schemaVersion: 1;
  readonly actorEmployeeId: InventoryId;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: InventoryId;
  readonly occurredAt: string;
  readonly requestId: string;
  readonly summary: Readonly<Record<string, string | number | boolean | null>>;
}

/** Inventory-local audit port; employee account and role ownership stays with Employees. */
export interface InventoryAuditRecorder {
  record(event: InventoryAuditEvent): Promise<void>;
}

/** Sales-owned receipt read port used by the warehouse receipt aggregation. */
export interface SalesReceiptReader {
  listCustomerPurchaseReceipts(): Promise<readonly WarehouseReceiptSummary[]>;
  getCustomerPurchaseReceipt(id: string): Promise<WarehouseReceiptSummary | null>;
}
