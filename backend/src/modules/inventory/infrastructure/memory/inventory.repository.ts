import { ConflictError, NotFoundError, ValidationError } from "../../../../shared/errors/app-error.js";
import type { InventoryRepository, StockReservationInput, StockShortage } from "../../application/ports.js";
import type {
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
  UpdateLocationInput,
  UpdatePricingInput,
  UpdateProductInput,
  UpdateSupplierInput,
} from "../../domain/models.js";
import { assertDetailsUnchanged, assertPricingUnchanged } from "../../domain/edit-conflict.js";
import { calculatePricing } from "../../domain/pricing.js";

/** Volatile development adapter. Replace with an Inventory-owned PostgreSQL repository. */
export class InMemoryInventoryRepository implements InventoryRepository {
  private readonly products = new Map<string, Product>();
  private readonly adjustmentsByKey = new Map<string, StockAdjustment>();
  private readonly locations = new Map<string, StorageLocation>();
  private readonly suppliers = new Map<string, Supplier>();
  private readonly productSuppliers = new Map<string, ProductSupplier>();
  private readonly supplyOrders = new Map<string, SupplyOrder>();
  private readonly deliveryReceipts = new Map<string, DeliveryReceipt>();
  private readonly deliveriesByKey = new Map<string, DeliveryReceipt>();
  private readonly movementsByProduct = new Map<string, StockMovement[]>();
  private readonly salesEvents = new Map<string, { readonly fingerprint: string; readonly movements: readonly StockMovement[] }>();
  private readonly appliedSales = new Set<string>();
  private readonly reservations = new Map<string, { readonly quantities: ReadonlyMap<string, number>; readonly expiresAt: string }>();

  clear(): void {
    this.products.clear();
    this.adjustmentsByKey.clear();
    this.locations.clear();
    this.suppliers.clear();
    this.productSuppliers.clear();
    this.supplyOrders.clear();
    this.deliveryReceipts.clear();
    this.deliveriesByKey.clear();
    this.movementsByProduct.clear();
    this.salesEvents.clear();
    this.appliedSales.clear();
    this.reservations.clear();
  }

  async createProduct(product: Product): Promise<Product> {
    if (this.products.has(product.id)) throw new ConflictError("A product with this ID already exists.");
    if ([...this.products.values()].some((current) => current.ean === product.ean)) {
      throw new ConflictError("A product with this EAN already exists.");
    }
    this.products.set(product.id, product);
    return product;
  }

  async findProductById(id: string): Promise<Product | null> {
    return this.products.get(id) ?? null;
  }

  async findProductByEan(ean: string): Promise<Product | null> {
    return [...this.products.values()].find((product) => product.ean === ean) ?? null;
  }

  async listProducts(filters: {
    readonly query?: string;
    readonly active?: boolean;
    readonly locationId?: string;
    readonly belowReorderLevel?: boolean;
  }): Promise<readonly Product[]> {
    const query = filters.query?.trim().toLocaleLowerCase();
    return [...this.products.values()].filter((product) => {
      if (filters.active !== undefined && product.active !== filters.active) return false;
      if (filters.locationId !== undefined && !product.locationIds.includes(filters.locationId)) return false;
      if (filters.belowReorderLevel && (product.reorderLevel === null || product.stockQuantity > product.reorderLevel)) return false;
      if (query && !product.name.toLocaleLowerCase().includes(query) && !product.ean.includes(query)) return false;
      return true;
    });
  }

  async updateProduct(id: string, input: UpdateProductInput, updatedAt: string): Promise<Product | null> {
    const current = this.products.get(id);
    if (!current) return null;
    assertDetailsUnchanged(current, input.expected);
    if (input.ean && input.ean !== current.ean && [...this.products.values()].some((product) => product.id !== id && product.ean === input.ean)) {
      throw new ConflictError("A product with this EAN already exists.");
    }
    const updated: Product = {
      ...current,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.ean !== undefined ? { ean: input.ean } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      updatedAt,
      version: current.version + 1,
    };
    this.products.set(id, updated);
    return updated;
  }

  async updatePricing(id: string, pricing: UpdatePricingInput, updatedAt: string): Promise<Product | null> {
    const current = this.products.get(id);
    if (!current) return null;
    assertPricingUnchanged(current.pricing, pricing.expected);
    const updated: Product = {
      ...current,
      pricing: calculatePricing(pricing.buyInPriceMinor, pricing.salePriceMinor, pricing.currency, updatedAt),
      updatedAt,
      version: current.version + 1,
    };
    this.products.set(id, updated);
    return updated;
  }

  async applyStockAdjustment(input: StockAdjustmentInput): Promise<{ readonly adjustment: StockAdjustment; readonly replayed: boolean }> {
    const prior = this.adjustmentsByKey.get(input.idempotencyKey);
    if (prior) {
      const sameOperation = prior.productId === input.productId
        && prior.delta === input.delta
        && prior.reason === input.reason
        && prior.employeeId === input.employeeId
        && prior.note === input.note;
      if (!sameOperation) throw new ConflictError("The idempotency key was already used for a different stock adjustment.");
      return { adjustment: prior, replayed: true };
    }

    const current = this.products.get(input.productId);
    if (!current) throw new NotFoundError("The product was not found.");
    const quantityAfter = current.stockQuantity + input.delta;
    if (!Number.isSafeInteger(quantityAfter) || quantityAfter < 0) {
      throw new ValidationError([{ field: "delta", issue: "The adjustment would result in an invalid stock quantity." }]);
    }
    const adjustment: StockAdjustment = {
      ...input,
      quantityAfter,
    };
    this.products.set(input.productId, {
      ...current,
      stockQuantity: quantityAfter,
      updatedAt: input.occurredAt,
      version: current.version + 1,
    });
    this.adjustmentsByKey.set(input.idempotencyKey, adjustment);
    this.addMovement({
      id: adjustment.id,
      productId: adjustment.productId,
      delta: adjustment.delta,
      quantityAfter: adjustment.quantityAfter,
      reason: adjustment.reason,
      referenceId: adjustment.id,
      employeeId: adjustment.employeeId,
      occurredAt: adjustment.occurredAt,
    });
    return { adjustment, replayed: false };
  }

  async setReorderLevel(input: SetReorderLevelInput): Promise<Product | null> {
    const current = this.products.get(input.productId);
    if (!current) return null;
    const updated: Product = {
      ...current,
      reorderLevel: input.minimumQuantity,
      updatedAt: input.updatedAt,
      version: current.version + 1,
    };
    this.products.set(input.productId, updated);
    return updated;
  }

  async listReorderItems(): Promise<readonly ReorderItem[]> {
    return [...this.products.values()]
      .filter((product) => product.active && product.reorderLevel !== null && product.stockQuantity <= product.reorderLevel)
      .map((product) => ({ product, currentQuantity: product.stockQuantity, reorderLevel: product.reorderLevel as number }));
  }

  async createLocation(location: StorageLocation): Promise<StorageLocation> {
    if ([...this.locations.values()].some((value) => value.code.toLocaleLowerCase() === location.code.toLocaleLowerCase())) {
      throw new ConflictError("A storage location with this code already exists.");
    }
    this.locations.set(location.id, location);
    return location;
  }

  async findLocationById(id: string): Promise<StorageLocation | null> {
    return this.locations.get(id) ?? null;
  }

  async listLocations(): Promise<readonly StorageLocation[]> {
    return [...this.locations.values()];
  }

  async updateLocation(id: string, input: UpdateLocationInput, updatedAt: string): Promise<StorageLocation | null> {
    const current = this.locations.get(id);
    if (!current) return null;
    const updated: StorageLocation = {
      ...current,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      updatedAt,
    };
    this.locations.set(id, updated);
    return updated;
  }

  async associateProductLocation(productId: string, locationId: string, updatedAt: string): Promise<Product | null> {
    const product = this.products.get(productId);
    if (!product) return null;
    const location = this.locations.get(locationId);
    if (!location || !location.active) throw new NotFoundError("The active storage location was not found.");
    if (product.locationIds.includes(locationId)) throw new ConflictError("The product is already associated with this location.");
    const updated = { ...product, locationIds: [...product.locationIds, locationId], updatedAt, version: product.version + 1 };
    this.products.set(productId, updated);
    return updated;
  }

  async disassociateProductLocation(productId: string, locationId: string, updatedAt: string): Promise<Product | null> {
    const product = this.products.get(productId);
    if (!product) return null;
    if (!product.locationIds.includes(locationId)) throw new NotFoundError("The product-location association was not found.");
    const updated = {
      ...product,
      locationIds: product.locationIds.filter((currentId) => currentId !== locationId),
      updatedAt,
      version: product.version + 1,
    };
    this.products.set(productId, updated);
    return updated;
  }

  async createSupplier(supplier: Supplier): Promise<Supplier> {
    if (supplier.externalReference && [...this.suppliers.values()].some((value) => value.externalReference === supplier.externalReference)) {
      throw new ConflictError("A supplier with this external reference already exists.");
    }
    this.suppliers.set(supplier.id, supplier);
    return supplier;
  }

  async findSupplierById(id: string): Promise<Supplier | null> {
    return this.suppliers.get(id) ?? null;
  }

  async listSuppliers(query?: string): Promise<readonly Supplier[]> {
    const normalized = query?.trim().toLocaleLowerCase();
    return [...this.suppliers.values()].filter((supplier) => !normalized || supplier.name.toLocaleLowerCase().includes(normalized));
  }

  async updateSupplier(id: string, input: UpdateSupplierInput, updatedAt: string): Promise<Supplier | null> {
    const current = this.suppliers.get(id);
    if (!current) return null;
    const updated: Supplier = {
      ...current,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.contact !== undefined ? { contact: input.contact } : {}),
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(input.address !== undefined ? { address: input.address } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      updatedAt,
    };
    this.suppliers.set(id, updated);
    return updated;
  }

  async associateProductSupplier(association: ProductSupplier): Promise<ProductSupplier> {
    const product = this.products.get(association.productId);
    if (!product) throw new NotFoundError("The product was not found.");
    const supplier = this.suppliers.get(association.supplierId);
    if (!supplier || !supplier.active) throw new NotFoundError("The active supplier was not found.");
    const key = `${association.productId}:${association.supplierId}`;
    if (this.productSuppliers.has(key)) throw new ConflictError("The product is already associated with this supplier.");
    this.productSuppliers.set(key, association);
    return association;
  }

  async disassociateProductSupplier(productId: string, supplierId: string): Promise<void> {
    this.productSuppliers.delete(`${productId}:${supplierId}`);
  }

  async listProductSuppliers(productId: string): Promise<readonly Supplier[]> {
    if (!this.products.has(productId)) throw new NotFoundError("The product was not found.");
    return [...this.productSuppliers.values()]
      .filter((association) => association.productId === productId)
      .map((association) => this.suppliers.get(association.supplierId))
      .filter((supplier): supplier is Supplier => supplier !== undefined);
  }

  async listSupplierProducts(supplierId: string): Promise<readonly Product[]> {
    if (!this.suppliers.has(supplierId)) throw new NotFoundError("The supplier was not found.");
    return [...this.productSuppliers.values()]
      .filter((association) => association.supplierId === supplierId)
      .map((association) => this.products.get(association.productId))
      .filter((product): product is Product => product !== undefined);
  }

  async createSupplyOrder(order: SupplyOrder): Promise<SupplyOrder> {
    const supplier = this.suppliers.get(order.supplierId);
    if (!supplier || !supplier.active) throw new NotFoundError("The active supplier was not found.");
    for (const item of order.items) {
      const product = this.products.get(item.productId);
      if (!product || !product.active) throw new NotFoundError("An active ordered product was not found.");
      if (!this.productSuppliers.has(`${product.id}:${supplier.id}`)) {
        throw new ConflictError("The supplier is not associated with an ordered product.");
      }
    }
    this.supplyOrders.set(order.id, order);
    return order;
  }

  async findSupplyOrderById(id: string): Promise<SupplyOrder | null> {
    return this.supplyOrders.get(id) ?? null;
  }

  async listSupplyOrders(filters: { readonly supplierId?: string; readonly status?: string }): Promise<readonly SupplyOrder[]> {
    return [...this.supplyOrders.values()].filter((order) =>
      (filters.supplierId === undefined || order.supplierId === filters.supplierId)
      && (filters.status === undefined || order.status === filters.status));
  }

  async submitSupplyOrder(id: string, updatedAt: string): Promise<SupplyOrder | null> {
    const current = this.supplyOrders.get(id);
    if (!current) return null;
    if (current.status !== "draft") throw new ConflictError("Only draft supply orders can be submitted.");
    const updated: SupplyOrder = { ...current, status: "submitted", submittedAt: updatedAt, updatedAt, version: current.version + 1 };
    this.supplyOrders.set(id, updated);
    return updated;
  }

  async cancelSupplyOrder(id: string, reason: string, updatedAt: string): Promise<SupplyOrder | null> {
    const current = this.supplyOrders.get(id);
    if (!current) return null;
    if (current.status !== "draft" && current.status !== "submitted" && current.status !== "partially_received") {
      throw new ConflictError("This supply order can no longer be cancelled.");
    }
    const updated: SupplyOrder = {
      ...current,
      status: "cancelled",
      cancelledAt: updatedAt,
      updatedAt,
      note: current.note ? `${current.note}\nCancellation: ${reason}` : `Cancellation: ${reason}`,
      version: current.version + 1,
    };
    this.supplyOrders.set(id, updated);
    return updated;
  }

  async receiveDelivery(input: ReceiveDeliveryInput): Promise<{ readonly receipt: DeliveryReceipt; readonly replayed: boolean }> {
    const prior = this.deliveriesByKey.get(input.idempotencyKey);
    if (prior) {
      if (prior.payloadFingerprint !== input.payloadFingerprint) {
        throw new ConflictError("The idempotency key was already used for a different delivery receipt.");
      }
      return { receipt: prior, replayed: true };
    }
    if (!input.items.length) throw new ValidationError([{ field: "items", issue: "At least one received product is required." }]);
    const order = input.supplyOrderId ? this.supplyOrders.get(input.supplyOrderId) : undefined;
    if (input.supplyOrderId && !order) throw new NotFoundError("The supply order was not found.");
    if (order && order.status !== "submitted" && order.status !== "partially_received") {
      throw new ConflictError("The supply order is not open for receiving.");
    }
    if (order && input.supplierId && order.supplierId !== input.supplierId) {
      throw new ConflictError("The receipt supplier does not match the supply order supplier.");
    }
    const supplierId = input.supplierId ?? order?.supplierId;
    if (supplierId) {
      const supplier = this.suppliers.get(supplierId);
      // Goods already on order may still arrive after the supplier was deactivated.
      if (!supplier || (!supplier.active && !order)) throw new NotFoundError("The active supplier was not found.");
    }
    if (supplierId && input.supplierDeliveryReference && [...this.deliveryReceipts.values()].some((receipt) =>
      receipt.supplierId === supplierId && receipt.supplierDeliveryReference === input.supplierDeliveryReference)) {
      throw new ConflictError("A receipt already exists for this supplier delivery reference.");
    }

    const plannedQuantities = new Map<string, number>();
    const orderReceived = new Map<string, number>();
    const plannedMovements: Array<{ readonly productId: string; readonly delta: number; readonly quantityAfter: number }> = [];
    const receiptItems = input.items.map((item, index) => {
      const product = this.products.get(item.productId);
      if (!product) throw new NotFoundError("A received product was not found.");
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError([{ field: `items[${index}].quantity`, issue: "Must be a positive whole number." }]);
      }
      const nextStock = (plannedQuantities.get(product.id) ?? product.stockQuantity) + item.quantity;
      if (!Number.isSafeInteger(nextStock)) throw new ValidationError([{ field: `items[${index}].quantity`, issue: "Would exceed the supported stock quantity." }]);
      plannedQuantities.set(product.id, nextStock);
      plannedMovements.push({ productId: product.id, delta: item.quantity, quantityAfter: nextStock });
      let supplyOrderItemId = item.supplyOrderItemId;
      if (order) {
        const orderItem = supplyOrderItemId
          ? order.items.find((candidate) => candidate.id === supplyOrderItemId)
          : order.items.find((candidate) => candidate.productId === product.id && candidate.receivedQuantity + (orderReceived.get(candidate.id) ?? 0) < candidate.orderedQuantity);
        if (!orderItem || orderItem.productId !== product.id) {
          throw new ConflictError("A received item does not match an open supply order line.");
        }
        const received = orderItem.receivedQuantity + (orderReceived.get(orderItem.id) ?? 0) + item.quantity;
        if (received > orderItem.orderedQuantity) throw new ConflictError("Received quantity exceeds the ordered quantity.");
        orderReceived.set(orderItem.id, (orderReceived.get(orderItem.id) ?? 0) + item.quantity);
        supplyOrderItemId = orderItem.id;
      } else if (supplyOrderItemId) {
        throw new ConflictError("A supply-order line cannot be supplied without its order.");
      }
      return {
        id: `${input.id}:${index + 1}`,
        receiptId: input.id,
        productId: product.id,
        eanSnapshot: item.ean,
        productNameSnapshot: item.productName,
        ...(supplyOrderItemId ? { supplyOrderItemId } : {}),
        quantity: item.quantity,
        buyInPriceMinorSnapshot: item.buyInPriceMinor,
        currency: product.pricing.currency,
      };
    });

    const receipt: DeliveryReceipt = {
      id: input.id,
      ...(supplierId ? { supplierId } : {}),
      ...(input.supplyOrderId ? { supplyOrderId: input.supplyOrderId } : {}),
      ...(input.supplierDeliveryReference ? { supplierDeliveryReference: input.supplierDeliveryReference } : {}),
      idempotencyKey: input.idempotencyKey,
      payloadFingerprint: input.payloadFingerprint,
      items: receiptItems,
      receivedByEmployeeId: input.receivedByEmployeeId,
      receivedAt: input.receivedAt,
      ...(input.note ? { note: input.note } : {}),
    };

    for (const [productId, quantityAfter] of plannedQuantities) {
      const product = this.products.get(productId)!;
      this.products.set(product.id, { ...product, stockQuantity: quantityAfter, updatedAt: input.receivedAt, version: product.version + 1 });
    }
    for (const movement of plannedMovements) {
      this.addMovement({
        id: `${input.id}:${this.movementsByProduct.get(movement.productId)?.length ?? 0}`,
        productId: movement.productId,
        delta: movement.delta,
        quantityAfter: movement.quantityAfter,
        reason: "delivery_receipt",
        referenceId: input.id,
        employeeId: input.receivedByEmployeeId,
        occurredAt: input.receivedAt,
      });
    }
    if (order) {
      const items = order.items.map((item) => {
        const receivedQuantity = item.receivedQuantity + (orderReceived.get(item.id) ?? 0);
        return { ...item, receivedQuantity };
      });
      const status = items.every((item) => item.receivedQuantity === item.orderedQuantity) ? "received" : "partially_received";
      this.supplyOrders.set(order.id, {
        ...order,
        items,
        status,
        ...(status === "received" ? { receivedAt: input.receivedAt } : {}),
        updatedAt: input.receivedAt,
        version: order.version + 1,
      });
    }
    this.deliveryReceipts.set(receipt.id, receipt);
    this.deliveriesByKey.set(input.idempotencyKey, receipt);
    return { receipt, replayed: false };
  }

  async findDeliveryReceiptById(id: string): Promise<DeliveryReceipt | null> {
    return this.deliveryReceipts.get(id) ?? null;
  }

  async findDeliveryReceiptByIdempotencyKey(key: string): Promise<DeliveryReceipt | null> {
    return this.deliveriesByKey.get(key) ?? null;
  }

  async listDeliveryReceipts(): Promise<readonly DeliveryReceipt[]> {
    return [...this.deliveryReceipts.values()].sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
  }

  async listStockMovements(productId: string): Promise<readonly StockMovement[]> {
    return [...(this.movementsByProduct.get(productId) ?? [])];
  }

  async reserveStock(input: StockReservationInput): Promise<readonly StockShortage[]> {
    if (this.appliedSales.has(input.saleId)) return [];
    const quantities = new Map<string, number>();
    for (const item of input.items) quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    for (const [saleId, reservation] of this.reservations) if (reservation.expiresAt <= input.now) this.reservations.delete(saleId);
    const shortages: StockShortage[] = [];
    for (const [productId, quantity] of quantities) {
      let available = this.products.get(productId)?.stockQuantity ?? 0;
      for (const [saleId, reservation] of this.reservations) if (saleId !== input.saleId) available -= reservation.quantities.get(productId) ?? 0;
      if (available < quantity) shortages.push({ productId, available: Math.max(0, available) });
    }
    if (!shortages.length) this.reservations.set(input.saleId, { quantities, expiresAt: input.expiresAt });
    return shortages;
  }

  async releaseStock(saleId: string): Promise<void> {
    this.reservations.delete(saleId);
  }

  async heldQuantity(productId: string, now: string): Promise<number> {
    let held = 0;
    for (const { quantities, expiresAt } of this.reservations.values()) if (expiresAt > now) held += quantities.get(productId) ?? 0;
    return held;
  }

  async applySaleCompleted(input: {
    readonly eventId: string;
    readonly saleId: string;
    readonly occurredAt: string;
    readonly items: readonly { readonly productId: string; readonly quantity: number }[];
  }): Promise<{ readonly replayed: boolean; readonly movements: readonly StockMovement[] }> {
    const fingerprint = JSON.stringify({ saleId: input.saleId, occurredAt: input.occurredAt, items: input.items });
    const prior = this.salesEvents.get(input.eventId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new ConflictError("The event ID was already used for a different completed sale.");
      return { replayed: true, movements: prior.movements };
    }
    if (!input.items.length) throw new ValidationError([{ field: "items", issue: "A completed sale must contain at least one product." }]);
    const deductions = new Map<string, number>();
    for (const [index, item] of input.items.entries()) {
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError([{ field: `items[${index}].quantity`, issue: "Must be a positive whole number." }]);
      }
      if (!this.products.has(item.productId)) throw new NotFoundError("A sold product was not found in Inventory.");
      deductions.set(item.productId, (deductions.get(item.productId) ?? 0) + item.quantity);
    }
    for (const [productId, quantity] of deductions) {
      if (this.products.get(productId)!.stockQuantity < quantity) throw new ConflictError("The completed sale would result in insufficient inventory stock.");
    }
    const movements: StockMovement[] = [];
    for (const [productId, quantity] of deductions) {
      const current = this.products.get(productId)!;
      const quantityAfter = current.stockQuantity - quantity;
      const movement: StockMovement = {
        id: `${input.eventId}:${productId}`,
        productId,
        delta: -quantity,
        quantityAfter,
        reason: "sale",
        referenceId: input.saleId,
        eventId: input.eventId,
        occurredAt: input.occurredAt,
      };
      this.products.set(productId, { ...current, stockQuantity: quantityAfter, updatedAt: input.occurredAt, version: current.version + 1 });
      this.addMovement(movement);
      movements.push(movement);
    }
    this.salesEvents.set(input.eventId, { fingerprint, movements });
    this.appliedSales.add(input.saleId);
    this.reservations.delete(input.saleId);
    return { replayed: false, movements };
  }

  private addMovement(movement: StockMovement): void {
    const movements = this.movementsByProduct.get(movement.productId) ?? [];
    movements.push(movement);
    this.movementsByProduct.set(movement.productId, movements);
  }
}
