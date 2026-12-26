import {
  CartNotFoundError,
  CartExpiredError,
  CartNotEditableError,
  EmptyCartError,
  InsufficientStockError,
  IdempotencyConflictError,
  ProductInactiveError,
  PriceChangedError,
} from "../domain/errors.js";
import { calculateCartTotal, calculateLineTotal } from "../domain/money.js";
import type { CustomerOrder, Id, OrderItem } from "../domain/models.js";
import type { CartRepository, Clock, IdGenerator, OrderRepository, StockAvailabilityPort } from "./ports.js";
import { ProductLookupService } from "./product-lookup.service.js";

export interface CheckoutRequest {
  cartId: Id;
  customerId: Id;
  employeeId: Id;
  idempotencyKey: string;
}

export class CheckoutService {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly products: ProductLookupService,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly stock?: StockAvailabilityPort,
  ) {}

  async checkout(input: CheckoutRequest): Promise<CustomerOrder> {
    requireIdentifier(input.customerId, "customerId");
    requireIdentifier(input.employeeId, "employeeId");
    requireIdentifier(input.idempotencyKey, "idempotencyKey");

    const requestFingerprint = JSON.stringify({
      cartId: input.cartId,
      customerId: input.customerId,
      employeeId: input.employeeId,
    });
    const priorOrder = await this.orders.findByIdempotencyKey(input.employeeId, input.idempotencyKey);
    if (priorOrder) {
      if (priorOrder.requestFingerprint !== requestFingerprint) {
        throw new IdempotencyConflictError(input.idempotencyKey);
      }
      return cloneOrder(priorOrder);
    }

    const cart = await this.carts.findById(input.cartId);
    if (!cart) throw new CartNotFoundError(input.cartId);
    if (Date.parse(cart.expiresAt) <= this.clock.now().getTime()) {
      throw new CartExpiredError(input.cartId);
    }
    if (cart.status !== "open") throw new CartNotEditableError(input.cartId);
    if (cart.items.length === 0 || !cart.currency) throw new EmptyCartError(input.cartId);

    const refreshed = [];
    const changes: Array<{ ean: string; previousMinor: number; currentMinor: number }> = [];
    for (const item of cart.items) {
      const current = await this.products.findByEan(item.ean);
      if (!current.active) throw new ProductInactiveError(item.ean);
      if (current.currency !== cart.currency) {
        throw new PriceChangedError([{ ean: item.ean, previousMinor: item.unitPriceMinor, currentMinor: current.unitPriceMinor }]);
      }
      if (current.unitPriceMinor !== item.unitPriceMinor) {
        changes.push({ ean: item.ean, previousMinor: item.unitPriceMinor, currentMinor: current.unitPriceMinor });
      }
      refreshed.push({ item, current });
    }
    if (changes.length > 0) throw new PriceChangedError(changes);
    await this.requireStock(refreshed.map(({ item, current }) => ({
      productId: current.productId, productName: current.name, quantity: item.quantity,
    })));

    const orderId = this.ids.nextId();
    const items: OrderItem[] = refreshed.map(({ item, current }) => ({
      id: this.ids.nextId(),
      orderId,
      productId: current.productId,
      productEan: item.ean,
      productName: current.name,
      quantity: item.quantity,
      unitPriceMinor: current.unitPriceMinor,
      lineTotalMinor: calculateLineTotal(item.quantity, current.unitPriceMinor),
    }));
    const totalMinor = calculateCartTotal(items.map((item) => ({
      ean: item.productEan,
      productName: item.productName,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: item.lineTotalMinor,
    })));
    const now = this.clock.now().toISOString();
    const order: CustomerOrder = {
      id: orderId,
      cartId: input.cartId,
      customerId: input.customerId,
      employeeId: input.employeeId,
      status: "pending_payment",
      items,
      currency: cart.currency,
      subtotalMinor: totalMinor,
      totalMinor,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
      createdAt: now,
    };

    await this.orders.create(order);
    await this.carts.save({ ...cart, status: "checked_out", updatedAt: now });
    return cloneOrder(order);
  }

  /** Checks stock without reserving it. If Inventory is unreachable the sale continues, as the design requires. */
  private async requireStock(lines: ReadonlyArray<{ productId: Id; productName: string; quantity: number }>): Promise<void> {
    const available = await this.stock?.availableQuantities(lines.map((line) => line.productId)).catch(() => undefined);
    if (!available) return;
    const shortages = lines
      .map((line) => ({ ...line, available: available.get(line.productId) ?? 0 }))
      .filter((line) => line.available < line.quantity);
    if (shortages.length > 0) throw new InsufficientStockError(shortages);
  }

  async get(orderId: Id): Promise<CustomerOrder | null> {
    const order = await this.orders.findById(orderId);
    return order ? cloneOrder(order) : null;
  }
}

function requireIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} is required.`);
  }
}

function cloneOrder(order: CustomerOrder): CustomerOrder {
  return { ...order, items: order.items.map((item) => ({ ...item })) };
}
