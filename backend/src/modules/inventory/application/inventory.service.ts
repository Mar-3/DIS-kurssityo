import { createHash, randomUUID } from "node:crypto";
import { ConflictError, DependencyUnavailableError, NotFoundError, ValidationError } from "../../../shared/errors/app-error.js";
import type { InventoryRepository, InventoryService } from "./ports.js";
import { assertValidEan } from "../domain/ean.js";
import type {
  CreateLocationInput,
  CreateProductInput,
  CreateSupplierInput,
  CreateSupplyOrderInput,
  DeliveryReceipt,
  Product,
  ProductSupplier,
  ReceiveDeliveryInput,
  StockAdjustment,
  StockAdjustmentInput,
  StorageLocation,
  Supplier,
  SupplyOrder,
  UpdateLocationInput,
  UpdatePricingInput,
  UpdateProductInput,
  UpdateSupplierInput,
  WarehouseReceiptSummary,
} from "../domain/models.js";
import type { SalesReceiptReader } from "../contracts/events.js";
import type { CatalogChangePublisher } from "../contracts/events.js";
import { toCatalogProductChangedEvent } from "../contracts/events.js";
import { calculatePricing } from "../domain/pricing.js";

export class DefaultInventoryService implements InventoryService {
  constructor(
    private readonly repository: InventoryRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly createId: () => string = randomUUID,
    private readonly salesReceiptReader?: SalesReceiptReader,
    private readonly catalogPublisher?: CatalogChangePublisher,
  ) {}

  async createProduct(input: CreateProductInput): Promise<Product> {
    const name = input.name.trim();
    if (!name) throw new ValidationError([{ field: "name", issue: "Must not be empty." }]);
    assertValidEan(input.ean);
    validateReorderLevel(input.reorderLevel);
    const timestamp = this.now().toISOString();
    const product: Product = {
      id: this.createId(),
      name,
      ean: input.ean,
      active: true,
      pricing: calculatePricing(input.buyInPriceMinor, input.salePriceMinor, input.currency, timestamp),
      stockQuantity: 0,
      reorderLevel: input.reorderLevel ?? null,
      locationIds: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      version: 1,
    };
    const created = await this.repository.createProduct(product);
    await this.publishCatalogChange(created);
    return created;
  }

  async getProduct(id: string): Promise<Product> {
    const product = await this.repository.findProductById(id);
    if (!product) throw new NotFoundError("The product was not found.");
    return product;
  }

  async getProductByEan(ean: string): Promise<Product> {
    assertValidEan(ean);
    const product = await this.repository.findProductByEan(ean);
    if (!product) throw new NotFoundError("The product was not found.");
    return product;
  }

  getHeldQuantity(productId: string): Promise<number> {
    return this.repository.heldQuantity(productId, this.now().toISOString());
  }

  listProducts(filters: {
    readonly query?: string;
    readonly active?: boolean;
    readonly locationId?: string;
    readonly belowReorderLevel?: boolean;
  } & { readonly limit?: number; readonly cursor?: number }): Promise<readonly Product[]> {
    return this.repository.listProducts(filters);
  }

  async updateProduct(id: string, input: UpdateProductInput): Promise<Product> {
    if (input.name !== undefined && !input.name.trim()) {
      throw new ValidationError([{ field: "name", issue: "Must not be empty." }]);
    }
    if (input.ean !== undefined) assertValidEan(input.ean);
    const updated = await this.repository.updateProduct(
      id,
      { ...input, ...(input.name !== undefined ? { name: input.name.trim() } : {}) },
      this.now().toISOString(),
    );
    if (!updated) throw new NotFoundError("The product was not found.");
    await this.publishCatalogChange(updated);
    return updated;
  }

  async updatePricing(id: string, input: UpdatePricingInput): Promise<Product> {
    calculatePricing(input.buyInPriceMinor, input.salePriceMinor, input.currency, this.now().toISOString());
    const updated = await this.repository.updatePricing(id, input, this.now().toISOString());
    if (!updated) throw new NotFoundError("The product was not found.");
    await this.publishCatalogChange(updated);
    return updated;
  }

  adjustStock(input: Omit<StockAdjustmentInput, "id" | "occurredAt">): Promise<{ readonly adjustment: import("../domain/models.js").StockAdjustment; readonly replayed: boolean }> {
    if (!Number.isSafeInteger(input.delta) || input.delta === 0) {
      throw new ValidationError([{ field: "delta", issue: "Must be a non-zero safe integer." }]);
    }
    if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) {
      throw new ValidationError([{ field: "idempotencyKey", issue: "Must contain between 1 and 200 characters." }]);
    }
    if (input.reason !== "manual_adjustment" && input.reason !== "correction") {
      throw new ValidationError([{ field: "reason", issue: "Must be manual_adjustment or correction." }]);
    }
    if (input.note !== undefined && input.note.length > 1000) {
      throw new ValidationError([{ field: "note", issue: "Must not exceed 1000 characters." }]);
    }
    return this.repository.applyStockAdjustment({
      ...input,
      idempotencyKey: input.idempotencyKey.trim(),
      id: this.createId(),
      occurredAt: this.now().toISOString(),
    });
  }

  async setReorderLevel(productId: string, minimumQuantity: number): Promise<Product> {
    validateReorderLevel(minimumQuantity);
    const updated = await this.repository.setReorderLevel({ productId, minimumQuantity, updatedAt: this.now().toISOString() });
    if (!updated) throw new NotFoundError("The product was not found.");
    return updated;
  }

  listReorderItems() {
    return this.repository.listReorderItems();
  }

  async createLocation(input: CreateLocationInput): Promise<StorageLocation> {
    const code = requiredText(input.code, "code", 80);
    const name = requiredText(input.name, "name", 200);
    const timestamp = this.now().toISOString();
    return this.repository.createLocation({
      id: this.createId(),
      code,
      name,
      ...(input.description !== undefined ? { description: boundedText(input.description, "description", 1000) } : {}),
      active: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }

  listLocations(): Promise<readonly StorageLocation[]> {
    return this.repository.listLocations();
  }

  async updateLocation(id: string, input: UpdateLocationInput): Promise<StorageLocation> {
    if (input.name !== undefined) requiredText(input.name, "name", 200);
    if (input.description !== undefined) boundedText(input.description, "description", 1000);
    const updated = await this.repository.updateLocation(id, input, this.now().toISOString());
    if (!updated) throw new NotFoundError("The storage location was not found.");
    return updated;
  }

  async assignProductLocation(productId: string, locationId: string): Promise<StorageLocation> {
    const product = await this.repository.associateProductLocation(productId, locationId, this.now().toISOString());
    if (!product) throw new NotFoundError("The product was not found.");
    const location = await this.repository.findLocationById(locationId);
    if (!location) throw new NotFoundError("The storage location was not found.");
    return location;
  }

  async removeProductLocation(productId: string, locationId: string): Promise<void> {
    const product = await this.repository.disassociateProductLocation(productId, locationId, this.now().toISOString());
    if (!product) throw new NotFoundError("The product was not found.");
  }

  async createSupplier(input: CreateSupplierInput): Promise<Supplier> {
    const name = requiredText(input.name, "name", 200);
    const externalReference = optionalText(input.externalReference, "externalReference", 120);
    const email = optionalText(input.email, "email", 254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ValidationError([{ field: "email", issue: "Must be a valid email address." }]);
    }
    const timestamp = this.now().toISOString();
    return this.repository.createSupplier({
      id: this.createId(),
      name,
      ...(externalReference ? { externalReference } : {}),
      ...(optionalText(input.contact, "contact", 200) ? { contact: input.contact!.trim() } : {}),
      ...(email ? { email } : {}),
      ...(optionalText(input.phone, "phone", 80) ? { phone: input.phone!.trim() } : {}),
      ...(optionalText(input.address, "address", 1000) ? { address: input.address!.trim() } : {}),
      active: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }

  listSuppliers(query?: string): Promise<readonly Supplier[]> {
    return this.repository.listSuppliers(query);
  }

  async getSupplier(id: string): Promise<Supplier> {
    const supplier = await this.repository.findSupplierById(id);
    if (!supplier) throw new NotFoundError("The supplier was not found.");
    return supplier;
  }

  async updateSupplier(id: string, input: UpdateSupplierInput): Promise<Supplier> {
    if (input.name !== undefined) requiredText(input.name, "name", 200);
    if (input.email !== undefined && input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
      throw new ValidationError([{ field: "email", issue: "Must be a valid email address." }]);
    }
    const updated = await this.repository.updateSupplier(id, input, this.now().toISOString());
    if (!updated) throw new NotFoundError("The supplier was not found.");
    return updated;
  }

  async assignProductSupplier(productId: string, supplierId: string, supplierProductCode?: string): Promise<ProductSupplier> {
    await this.getProduct(productId);
    const supplier = await this.repository.findSupplierById(supplierId);
    if (!supplier || !supplier.active) throw new NotFoundError("The active supplier was not found.");
    return this.repository.associateProductSupplier({
      productId,
      supplierId,
      ...(supplierProductCode ? { supplierProductCode: requiredText(supplierProductCode, "supplierProductCode", 120) } : {}),
      createdAt: this.now().toISOString(),
    });
  }

  async listProductSuppliers(productId: string): Promise<readonly Supplier[]> {
    await this.getProduct(productId);
    return this.repository.listProductSuppliers(productId);
  }

  async listSupplierProducts(supplierId: string): Promise<readonly Product[]> {
    await this.getSupplier(supplierId);
    return this.repository.listSupplierProducts(supplierId);
  }

  async createSupplyOrder(input: CreateSupplyOrderInput): Promise<SupplyOrder> {
    if (!input.items.length) throw new ValidationError([{ field: "items", issue: "At least one order item is required." }]);
    if (new Set(input.items.map((item) => item.productId)).size !== input.items.length) {
      throw new ValidationError([{ field: "items", issue: "Each product may appear only once; combine duplicate lines." }]);
    }
    const supplier = await this.repository.findSupplierById(input.supplierId);
    if (!supplier || !supplier.active) throw new NotFoundError("The active supplier was not found.");
    const items = await Promise.all(input.items.map(async (item) => {
      if (!Number.isSafeInteger(item.orderedQuantity) || item.orderedQuantity <= 0) {
        throw new ValidationError([{ field: "items", issue: "Ordered quantities must be positive whole numbers." }]);
      }
      const product = await this.getProduct(item.productId);
      if (!product.active) throw new ConflictError("Inactive products cannot be added to a supply order.");
      return {
        id: this.createId(),
        supplyOrderId: "pending",
        productId: product.id,
        productNameSnapshot: product.name,
        orderedQuantity: item.orderedQuantity,
        receivedQuantity: 0,
        unitBuyInPriceMinorSnapshot: product.pricing.buyInPriceMinor,
        currency: product.pricing.currency,
      };
    }));
    const id = this.createId();
    const timestamp = this.now().toISOString();
    const expectedAt = optionalDate(input.expectedAt, "expectedAt");
    const note = optionalText(input.note, "note", 1000);
    const order: SupplyOrder = {
      id,
      supplierId: supplier.id,
      status: "draft",
      items: items.map((item) => ({ ...item, supplyOrderId: id })),
      createdByEmployeeId: input.createdByEmployeeId,
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(expectedAt ? { expectedAt } : {}),
      ...(note ? { note } : {}),
      version: 1,
    };
    return this.repository.createSupplyOrder(order);
  }

  listSupplyOrders(filters: { readonly supplierId?: string; readonly status?: string }): Promise<readonly SupplyOrder[]> {
    return this.repository.listSupplyOrders(filters);
  }

  async getSupplyOrder(id: string): Promise<SupplyOrder> {
    const order = await this.repository.findSupplyOrderById(id);
    if (!order) throw new NotFoundError("The supply order was not found.");
    return order;
  }

  async submitSupplyOrder(id: string): Promise<SupplyOrder> {
    const order = await this.repository.submitSupplyOrder(id, this.now().toISOString());
    if (!order) throw new NotFoundError("The supply order was not found.");
    return order;
  }

  async cancelSupplyOrder(id: string, reason: string): Promise<SupplyOrder> {
    const cleanReason = requiredText(reason, "reason", 500);
    const order = await this.repository.cancelSupplyOrder(id, cleanReason, this.now().toISOString());
    if (!order) throw new NotFoundError("The supply order was not found.");
    return order;
  }

  async receiveDelivery(input: {
    readonly supplierId?: string;
    readonly supplyOrderId?: string;
    readonly supplierDeliveryReference?: string;
    readonly idempotencyKey: string;
    readonly items: readonly { readonly ean: string; readonly quantity: number; readonly supplyOrderItemId?: string }[];
    readonly receivedByEmployeeId: string;
    readonly note?: string;
  }): Promise<{ readonly receipt: DeliveryReceipt; readonly replayed: boolean }> {
    const idempotencyKey = requiredText(input.idempotencyKey, "Idempotency-Key", 200);
    if (!input.items.length) throw new ValidationError([{ field: "items", issue: "At least one received item is required." }]);
    if (!input.supplierId && !input.supplyOrderId) {
      throw new ValidationError([{ field: "supplierId", issue: "A supplier or supply order is required for a purchase receipt." }]);
    }
    // SHA-256 of the canonical request, so a retry with the same key can be told apart from a different delivery.
    const requestFingerprint = sha256(JSON.stringify({
      supplierId: input.supplierId ?? null,
      supplyOrderId: input.supplyOrderId ?? null,
      supplierDeliveryReference: input.supplierDeliveryReference ?? null,
      items: input.items.map((item) => ({ ean: item.ean, quantity: item.quantity, supplyOrderItemId: item.supplyOrderItemId ?? null })),
      receivedByEmployeeId: input.receivedByEmployeeId,
      note: input.note ?? null,
    }));
    const prior = await this.repository.findDeliveryReceiptByIdempotencyKey(idempotencyKey);
    if (prior) {
      if (prior.payloadFingerprint !== requestFingerprint) {
        throw new ConflictError("The idempotency key was already used for a different delivery receipt.");
      }
      return { receipt: prior, replayed: true };
    }
    if (input.supplyOrderId && input.supplierId) {
      const order = await this.getSupplyOrder(input.supplyOrderId);
      if (order.supplierId !== input.supplierId) throw new ValidationError([{ field: "supplierId", issue: "Must match the selected supply order." }]);
    }
    const resolvedItems = await Promise.all(input.items.map(async (item) => {
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError([{ field: "items.quantity", issue: "Must be a positive whole number." }]);
      }
      assertValidEan(item.ean);
      const product = await this.getProductByEan(item.ean);
      // Goods already on order may still arrive after the product was deactivated.
      if (!product.active && !input.supplyOrderId) throw new ConflictError("Inactive products cannot be received into stock.");
      return {
        productId: product.id,
        ean: product.ean,
        productName: product.name,
        quantity: item.quantity,
        ...(item.supplyOrderItemId ? { supplyOrderItemId: item.supplyOrderItemId } : {}),
        buyInPriceMinor: product.pricing.buyInPriceMinor,
      };
    }));
    const payload: ReceiveDeliveryInput = {
      id: this.createId(),
      ...(input.supplierId ? { supplierId: input.supplierId } : {}),
      ...(input.supplyOrderId ? { supplyOrderId: input.supplyOrderId } : {}),
      ...(input.supplierDeliveryReference ? { supplierDeliveryReference: input.supplierDeliveryReference } : {}),
      idempotencyKey,
      payloadFingerprint: requestFingerprint,
      items: resolvedItems,
      receivedByEmployeeId: input.receivedByEmployeeId,
      receivedAt: this.now().toISOString(),
      ...(input.note ? { note: input.note } : {}),
    };
    return this.repository.receiveDelivery(payload);
  }

  listDeliveryReceipts(): Promise<readonly DeliveryReceipt[]> {
    return this.repository.listDeliveryReceipts();
  }

  listStockMovements(productId: string): Promise<readonly import("../domain/models.js").StockMovement[]> {
    return this.repository.listStockMovements(productId);
  }

  async listWarehouseReceipts(filters: {
    readonly type?: "supplier_purchase" | "customer_purchase";
    readonly since?: string;
    readonly until?: string;
  } = {}): Promise<readonly WarehouseReceiptSummary[]> {
    const [receipts, suppliers] = filters.type === "customer_purchase"
      ? [[], []]
      : await Promise.all([this.repository.listDeliveryReceipts(), this.repository.listSuppliers()]);
    const suppliersById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
    const supplierReceipts = receipts.map((receipt) => {
      const supplier = receipt.supplierId ? suppliersById.get(receipt.supplierId) : undefined;
      const currency = receipt.items[0]?.currency;
      const totalMinor = currency && receipt.items.every((item) => item.currency === currency)
        ? receipt.items.reduce((total, item) => total + item.buyInPriceMinorSnapshot * item.quantity, 0)
        : undefined;
      return {
        id: receipt.id,
        type: "supplier_purchase" as const,
        occurredAt: receipt.receivedAt,
        ...(receipt.supplierDeliveryReference ? { reference: receipt.supplierDeliveryReference } : {}),
        ...(supplier ? { counterparty: { id: supplier.id, name: supplier.name } } : {}),
        lines: receipt.items.map((item) => ({
          productId: item.productId,
          productName: item.productNameSnapshot,
          ean: item.eanSnapshot,
          quantity: item.quantity,
          unitPriceMinor: item.buyInPriceMinorSnapshot,
        })),
        ...(currency ? { currency } : {}),
        ...(totalMinor !== undefined ? { totalMinor } : {}),
      };
    });
    let customerReceipts: readonly WarehouseReceiptSummary[] = [];
    if (filters.type !== "supplier_purchase") {
      try {
        customerReceipts = await this.salesReceiptReader?.listCustomerPurchaseReceipts() ?? [];
      } catch {
        throw new DependencyUnavailableError("Customer purchase receipts are temporarily unavailable.");
      }
    }
    const allReceipts = [...supplierReceipts, ...customerReceipts];
    return allReceipts
      .filter((receipt) => (!filters.since || receipt.occurredAt >= filters.since)
        && (!filters.until || receipt.occurredAt <= filters.until))
      .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
  }

  async getWarehouseReceipt(type: "supplier_purchase" | "customer_purchase", id: string): Promise<WarehouseReceiptSummary> {
    if (type === "customer_purchase") {
      let receipt: WarehouseReceiptSummary | null | undefined;
      try {
        receipt = await this.salesReceiptReader?.getCustomerPurchaseReceipt(id);
      } catch {
        throw new DependencyUnavailableError("Customer purchase receipts are temporarily unavailable.");
      }
      if (!receipt) throw new NotFoundError("The customer purchase receipt was not found.");
      return receipt;
    }
    const receipt = await this.repository.findDeliveryReceiptById(id);
    if (!receipt) throw new NotFoundError("The supplier purchase receipt was not found.");
    const supplier = receipt.supplierId ? await this.repository.findSupplierById(receipt.supplierId) : null;
    const currency = receipt.items[0]?.currency;
    const totalMinor = currency && receipt.items.every((item) => item.currency === currency)
      ? receipt.items.reduce((total, item) => total + item.buyInPriceMinorSnapshot * item.quantity, 0)
      : undefined;
    return {
      id: receipt.id,
      type: "supplier_purchase",
      occurredAt: receipt.receivedAt,
      ...(receipt.supplierDeliveryReference ? { reference: receipt.supplierDeliveryReference } : {}),
      ...(supplier ? { counterparty: { id: supplier.id, name: supplier.name } } : {}),
      lines: receipt.items.map((item) => ({
        productId: item.productId,
        productName: item.productNameSnapshot,
        ean: item.eanSnapshot,
        quantity: item.quantity,
        unitPriceMinor: item.buyInPriceMinorSnapshot,
      })),
      ...(currency ? { currency } : {}),
      ...(totalMinor !== undefined ? { totalMinor } : {}),
    };
  }

  private async publishCatalogChange(product: Product): Promise<void> {
    if (this.catalogPublisher) {
      await this.catalogPublisher.publish(toCatalogProductChangedEvent(this.createId(), product));
    }
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function validateReorderLevel(value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new ValidationError([{ field: "reorderLevel", issue: "Must be a non-negative whole number." }]);
  }
}

function requiredText(value: string, field: string, maxLength: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) {
    throw new ValidationError([{ field, issue: `Must contain between 1 and ${maxLength} characters.` }]);
  }
  return normalized;
}

function optionalText(value: string | undefined, field: string, maxLength: number): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  return requiredText(value, field, maxLength);
}

function boundedText(value: string, field: string, maxLength: number): string {
  if (value.length > maxLength) throw new ValidationError([{ field, issue: `Must not exceed ${maxLength} characters.` }]);
  return value;
}

function optionalDate(value: string | undefined, field: string): string | undefined {
  if (value === undefined || value === "") return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new ValidationError([{ field, issue: "Must be a valid date/time." }]);
  return new Date(timestamp).toISOString();
}
