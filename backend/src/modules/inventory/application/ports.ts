import type {
  CreateProductInput,
  CreateLocationInput,
  CreateSupplierInput,
  CreateSupplyOrderInput,
  DeliveryReceipt,
  ProductSupplier,
  Product,
  ReorderItem,
  ReceiveDeliveryInput,
  SetReorderLevelInput,
  StockMovement,
  StockAdjustment,
  StockAdjustmentInput,
  StorageLocation,
  Supplier,
  SupplyOrder,
  UpdatePricingInput,
  UpdateLocationInput,
  UpdateProductInput,
  UpdateSupplierInput,
  WarehouseReceiptSummary,
} from "../domain/models.js";

export interface StockReservationInput {
  readonly saleId: string;
  readonly items: readonly { readonly productId: string; readonly quantity: number }[];
  readonly now: string;
  readonly expiresAt: string;
}

export interface StockShortage {
  readonly productId: string;
  readonly available: number;
}

export interface InventoryRepository {
  createProduct(product: Product): Promise<Product>;
  findProductById(id: string): Promise<Product | null>;
  findProductByEan(ean: string): Promise<Product | null>;
  listProducts(filters: {
    readonly query?: string;
    readonly active?: boolean;
    readonly locationId?: string;
    readonly belowReorderLevel?: boolean;
  }): Promise<readonly Product[]>;
  updateProduct(id: string, input: UpdateProductInput, updatedAt: string): Promise<Product | null>;
  updatePricing(id: string, pricing: UpdatePricingInput, updatedAt: string): Promise<Product | null>;
  applyStockAdjustment(input: StockAdjustmentInput): Promise<{ readonly adjustment: StockAdjustment; readonly replayed: boolean }>;
  setReorderLevel(input: SetReorderLevelInput): Promise<Product | null>;
  listReorderItems(): Promise<readonly ReorderItem[]>;
  createLocation(location: StorageLocation): Promise<StorageLocation>;
  findLocationById(id: string): Promise<StorageLocation | null>;
  listLocations(): Promise<readonly StorageLocation[]>;
  updateLocation(id: string, input: UpdateLocationInput, updatedAt: string): Promise<StorageLocation | null>;
  associateProductLocation(productId: string, locationId: string, updatedAt: string): Promise<Product | null>;
  disassociateProductLocation(productId: string, locationId: string, updatedAt: string): Promise<Product | null>;
  createSupplier(supplier: Supplier): Promise<Supplier>;
  findSupplierById(id: string): Promise<Supplier | null>;
  listSuppliers(query?: string): Promise<readonly Supplier[]>;
  updateSupplier(id: string, input: UpdateSupplierInput, updatedAt: string): Promise<Supplier | null>;
  associateProductSupplier(association: ProductSupplier): Promise<ProductSupplier>;
  disassociateProductSupplier(productId: string, supplierId: string): Promise<void>;
  listProductSuppliers(productId: string): Promise<readonly Supplier[]>;
  listSupplierProducts(supplierId: string): Promise<readonly Product[]>;
  createSupplyOrder(order: SupplyOrder): Promise<SupplyOrder>;
  findSupplyOrderById(id: string): Promise<SupplyOrder | null>;
  listSupplyOrders(filters: { readonly supplierId?: string; readonly status?: string }): Promise<readonly SupplyOrder[]>;
  submitSupplyOrder(id: string, updatedAt: string): Promise<SupplyOrder | null>;
  cancelSupplyOrder(id: string, reason: string, updatedAt: string): Promise<SupplyOrder | null>;
  receiveDelivery(input: ReceiveDeliveryInput): Promise<{ readonly receipt: DeliveryReceipt; readonly replayed: boolean }>;
  findDeliveryReceiptById(id: string): Promise<DeliveryReceipt | null>;
  findDeliveryReceiptByIdempotencyKey(key: string): Promise<DeliveryReceipt | null>;
  listDeliveryReceipts(): Promise<readonly DeliveryReceipt[]>;
  listStockMovements(productId: string): Promise<readonly StockMovement[]>;
  /**
   * Holds stock for one unpaid sale, replacing any hold it already has. All or nothing: returns
   * the shortages, or an empty list when everything is held. Does nothing for a sale already applied.
   */
  reserveStock(input: StockReservationInput): Promise<readonly StockShortage[]>;
  releaseStock(saleId: string): Promise<void>;
  /** Units of the product in holds that have not expired. */
  heldQuantity(productId: string, now: string): Promise<number>;
  /** Deducts a paid sale from stock and ends its reservation. */
  applySaleCompleted(input: {
    readonly eventId: string;
    readonly saleId: string;
    readonly occurredAt: string;
    readonly items: readonly { readonly productId: string; readonly quantity: number }[];
  }): Promise<{ readonly replayed: boolean; readonly movements: readonly StockMovement[] }>;
}

export interface InventoryService {
  createProduct(input: CreateProductInput): Promise<Product>;
  getProduct(id: string): Promise<Product>;
  getProductByEan(ean: string): Promise<Product>;
  /** Units held for orders that are not paid yet, or paid but not deducted. They are still part of the physical stock. */
  getHeldQuantity(productId: string): Promise<number>;
  listProducts(filters: {
    readonly query?: string;
    readonly active?: boolean;
    readonly locationId?: string;
    readonly belowReorderLevel?: boolean;
  } & { readonly limit?: number; readonly cursor?: number }): Promise<readonly Product[]>;
  updateProduct(id: string, input: UpdateProductInput): Promise<Product>;
  updatePricing(id: string, input: UpdatePricingInput): Promise<Product>;
  adjustStock(input: Omit<StockAdjustmentInput, "id" | "occurredAt">): Promise<{ readonly adjustment: StockAdjustment; readonly replayed: boolean }>;
  setReorderLevel(productId: string, minimumQuantity: number): Promise<Product>;
  listReorderItems(): Promise<readonly ReorderItem[]>;
  createLocation(input: CreateLocationInput): Promise<StorageLocation>;
  listLocations(): Promise<readonly StorageLocation[]>;
  updateLocation(id: string, input: UpdateLocationInput): Promise<StorageLocation>;
  assignProductLocation(productId: string, locationId: string): Promise<StorageLocation>;
  removeProductLocation(productId: string, locationId: string): Promise<void>;
  createSupplier(input: CreateSupplierInput): Promise<Supplier>;
  listSuppliers(query?: string): Promise<readonly Supplier[]>;
  getSupplier(id: string): Promise<Supplier>;
  updateSupplier(id: string, input: UpdateSupplierInput): Promise<Supplier>;
  assignProductSupplier(productId: string, supplierId: string, supplierProductCode?: string): Promise<ProductSupplier>;
  listProductSuppliers(productId: string): Promise<readonly Supplier[]>;
  listSupplierProducts(supplierId: string): Promise<readonly Product[]>;
  createSupplyOrder(input: CreateSupplyOrderInput): Promise<SupplyOrder>;
  listSupplyOrders(filters: { readonly supplierId?: string; readonly status?: string }): Promise<readonly SupplyOrder[]>;
  getSupplyOrder(id: string): Promise<SupplyOrder>;
  submitSupplyOrder(id: string): Promise<SupplyOrder>;
  cancelSupplyOrder(id: string, reason: string): Promise<SupplyOrder>;
  receiveDelivery(input: {
    readonly supplierId?: string;
    readonly supplyOrderId?: string;
    readonly supplierDeliveryReference?: string;
    readonly idempotencyKey: string;
    readonly items: readonly { readonly ean: string; readonly quantity: number; readonly supplyOrderItemId?: string }[];
    readonly receivedByEmployeeId: string;
    readonly note?: string;
  }): Promise<{ readonly receipt: DeliveryReceipt; readonly replayed: boolean }>;
  listDeliveryReceipts(): Promise<readonly DeliveryReceipt[]>;
  listStockMovements(productId: string): Promise<readonly StockMovement[]>;
  listWarehouseReceipts(filters?: {
    readonly type?: "supplier_purchase" | "customer_purchase";
    readonly since?: string;
    readonly until?: string;
  }): Promise<readonly WarehouseReceiptSummary[]>;
  getWarehouseReceipt(type: "supplier_purchase" | "customer_purchase", id: string): Promise<WarehouseReceiptSummary>;
}
