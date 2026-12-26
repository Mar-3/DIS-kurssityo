export type InventoryId = string;
export type CurrencyCode = string;
export type MinorUnits = number;
export type StockQuantity = number;

export interface ProductPricing {
  readonly buyInPriceMinor: MinorUnits;
  readonly salePriceMinor: MinorUnits;
  readonly currency: CurrencyCode;
  readonly grossProfitMinor: MinorUnits;
  /** Gross margin = (sale price - buy-in price) / sale price * 100. */
  readonly grossMarginPercent: number | null;
  readonly updatedAt: string;
}

export interface Product {
  readonly id: InventoryId;
  readonly name: string;
  readonly ean: string;
  readonly active: boolean;
  readonly pricing: ProductPricing;
  readonly stockQuantity: StockQuantity;
  readonly reorderLevel: StockQuantity | null;
  readonly locationIds: readonly InventoryId[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
}

export interface CreateProductInput {
  readonly name: string;
  readonly ean: string;
  readonly buyInPriceMinor: MinorUnits;
  readonly salePriceMinor: MinorUnits;
  readonly currency: CurrencyCode;
  readonly reorderLevel?: StockQuantity;
}

export interface UpdateProductInput {
  readonly name?: string;
  readonly ean?: string;
  readonly active?: boolean;
  /**
   * Values the editor saw before changing them. When given, the update is refused if any of
   * them has changed since. Product versions are not used for this because every sale bumps them.
   */
  readonly expected?: { readonly name?: string; readonly ean?: string; readonly active?: boolean };
}

export interface PricingValues {
  readonly buyInPriceMinor: MinorUnits;
  readonly salePriceMinor: MinorUnits;
  readonly currency: CurrencyCode;
}

export interface UpdatePricingInput extends PricingValues {
  /** Prices the editor saw before changing them; see UpdateProductInput.expected. */
  readonly expected?: PricingValues;
}

export interface StockAdjustment {
  readonly id: InventoryId;
  readonly productId: InventoryId;
  readonly delta: number;
  readonly quantityAfter: StockQuantity;
  readonly reason: "manual_adjustment" | "correction";
  readonly employeeId: InventoryId;
  readonly idempotencyKey: string;
  readonly note?: string;
  readonly occurredAt: string;
}

export interface StockAdjustmentInput {
  readonly productId: InventoryId;
  readonly delta: number;
  readonly reason: StockAdjustment["reason"];
  readonly employeeId: InventoryId;
  readonly idempotencyKey: string;
  readonly note?: string;
  readonly id: InventoryId;
  readonly occurredAt: string;
}

export interface ReorderItem {
  readonly product: Product;
  readonly currentQuantity: StockQuantity;
  readonly reorderLevel: StockQuantity;
}

export interface StorageLocation {
  readonly id: InventoryId;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateLocationInput {
  readonly code: string;
  readonly name: string;
  readonly description?: string;
}

export interface UpdateLocationInput {
  readonly name?: string;
  readonly description?: string;
  readonly active?: boolean;
}

export interface Supplier {
  readonly id: InventoryId;
  readonly name: string;
  readonly externalReference?: string;
  readonly contact?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateSupplierInput {
  readonly name: string;
  readonly externalReference?: string;
  readonly contact?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly address?: string;
}

export interface UpdateSupplierInput {
  readonly name?: string;
  readonly contact?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly active?: boolean;
}

export interface ProductSupplier {
  readonly productId: InventoryId;
  readonly supplierId: InventoryId;
  readonly supplierProductCode?: string;
  readonly createdAt: string;
}

export type SupplyOrderStatus = "draft" | "submitted" | "partially_received" | "received" | "cancelled";

export interface SupplyOrderItem {
  readonly id: InventoryId;
  readonly supplyOrderId: InventoryId;
  readonly productId: InventoryId;
  readonly productNameSnapshot: string;
  readonly orderedQuantity: StockQuantity;
  readonly receivedQuantity: StockQuantity;
  readonly unitBuyInPriceMinorSnapshot: MinorUnits;
  readonly currency: CurrencyCode;
}

export interface SupplyOrder {
  readonly id: InventoryId;
  readonly supplierId: InventoryId;
  readonly status: SupplyOrderStatus;
  readonly items: readonly SupplyOrderItem[];
  readonly createdByEmployeeId: InventoryId;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expectedAt?: string;
  readonly submittedAt?: string;
  readonly receivedAt?: string;
  readonly cancelledAt?: string;
  readonly note?: string;
  readonly version: number;
}

export interface CreateSupplyOrderInput {
  readonly supplierId: InventoryId;
  readonly items: readonly { readonly productId: InventoryId; readonly orderedQuantity: StockQuantity }[];
  readonly expectedAt?: string;
  readonly note?: string;
  readonly createdByEmployeeId: InventoryId;
}

export interface ResolvedDeliveryItem {
  readonly productId: InventoryId;
  readonly ean: string;
  readonly productName: string;
  readonly quantity: StockQuantity;
  readonly supplyOrderItemId?: InventoryId;
  readonly buyInPriceMinor: MinorUnits;
}

export interface DeliveryReceipt {
  readonly id: InventoryId;
  readonly supplierId?: InventoryId;
  readonly supplyOrderId?: InventoryId;
  readonly supplierDeliveryReference?: string;
  readonly idempotencyKey: string;
  readonly payloadFingerprint: string;
  readonly items: readonly DeliveryReceiptItem[];
  readonly receivedByEmployeeId: InventoryId;
  readonly receivedAt: string;
  readonly note?: string;
}

export interface DeliveryReceiptItem {
  readonly id: InventoryId;
  readonly receiptId: InventoryId;
  readonly productId: InventoryId;
  readonly eanSnapshot: string;
  readonly productNameSnapshot: string;
  readonly supplyOrderItemId?: InventoryId;
  readonly quantity: StockQuantity;
  readonly buyInPriceMinorSnapshot: MinorUnits;
  readonly currency: CurrencyCode;
}

export interface ReceiveDeliveryInput {
  readonly id: InventoryId;
  readonly supplierId?: InventoryId;
  readonly supplyOrderId?: InventoryId;
  readonly supplierDeliveryReference?: string;
  readonly idempotencyKey: string;
  readonly payloadFingerprint: string;
  readonly items: readonly ResolvedDeliveryItem[];
  readonly receivedByEmployeeId: InventoryId;
  readonly receivedAt: string;
  readonly note?: string;
}

export interface StockMovement {
  readonly id: InventoryId;
  readonly productId: InventoryId;
  readonly delta: number;
  readonly quantityAfter: StockQuantity;
  readonly reason: "delivery_receipt" | "sale" | "manual_adjustment" | "correction";
  readonly referenceId: InventoryId;
  readonly eventId?: InventoryId;
  readonly employeeId?: InventoryId;
  readonly occurredAt: string;
}

export type WarehouseReceiptType = "supplier_purchase" | "customer_purchase";

export interface WarehouseReceiptSummary {
  readonly id: InventoryId;
  readonly type: WarehouseReceiptType;
  readonly occurredAt: string;
  readonly reference?: string;
  readonly counterparty?: { readonly id?: InventoryId; readonly name?: string };
  readonly lines: readonly {
    readonly productId: InventoryId;
    readonly productName: string;
    readonly ean?: string;
    readonly quantity: StockQuantity;
    readonly unitPriceMinor?: MinorUnits;
  }[];
  readonly totalMinor?: MinorUnits;
  readonly currency?: CurrencyCode;
}

export interface SetReorderLevelInput {
  readonly productId: InventoryId;
  readonly minimumQuantity: StockQuantity;
  readonly updatedAt: string;
}
