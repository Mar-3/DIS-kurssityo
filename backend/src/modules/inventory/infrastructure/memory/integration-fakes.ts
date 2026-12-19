import type {
  CatalogChangePublisher,
  CatalogProductChangedEvent,
  InventoryAuditEvent,
  InventoryAuditRecorder,
  SalesReceiptReader,
} from "../../contracts/events.js";
import type { WarehouseReceiptSummary } from "../../domain/models.js";

/** Recording fake for contract development; it does not persist or deliver events. */
export class RecordingCatalogPublisher implements CatalogChangePublisher {
  readonly events: CatalogProductChangedEvent[] = [];

  async publish(event: CatalogProductChangedEvent): Promise<void> {
    this.events.push(event);
  }
}

/** Recording fake for contract development; it does not persist audit events. */
export class RecordingInventoryAuditRecorder implements InventoryAuditRecorder {
  readonly events: InventoryAuditEvent[] = [];

  async record(event: InventoryAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

/** Explicit placeholder used until Sales exposes its receipt reader port. */
export class EmptySalesReceiptReader implements SalesReceiptReader {
  async listCustomerPurchaseReceipts(): Promise<readonly WarehouseReceiptSummary[]> {
    return [];
  }

  async getCustomerPurchaseReceipt(_id: string): Promise<WarehouseReceiptSummary | null> {
    return null;
  }
}
