import {
  CartNotFoundError,
  CartExpiredError,
  CartNotEditableError,
  EmptyCartError,
  IdempotencyConflictError,
  ProductInactiveError,
  PriceChangedError,
} from "../domain/errors.js";
import { calculateCartTotal, calculateLineTotal } from "../domain/money.js";
import type { CustomerOrder, Id, OrderItem } from "../domain/models.js";
import type { CartRepository, Clock, IdGenerator, OrderRepository } from "./ports.js";
import { ProductLookupService } from "./product-lookup.service.js";
import { StockHold } from "./stock-hold.js";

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
    private readonly stock: StockHold = new StockHold(),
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
    try {
      // Holding the cart until it is marked checked out keeps it to one order and stops late edits.
      return await this.carts.withLock(input.cartId, async () =>
        (await this.findPrior(input, requestFingerprint)) ?? this.createOrder(input, requestFingerprint));
    } catch (error) {
      // The order may exist anyway: another API instance created it first, or its commit
      // succeeded but the confirmation was lost. Answer with that order.
      const created = await this.findPrior(input, requestFingerprint);
      if (created) return created;
      throw error;
    }
  }

  private async findPrior(input: CheckoutRequest, requestFingerprint: string): Promise<CustomerOrder | null> {
    const prior = await this.orders.findByIdempotencyKey(input.employeeId, input.idempotencyKey);
    if (!prior) return null;
    if (prior.requestFingerprint !== requestFingerprint) throw new IdempotencyConflictError(input.idempotencyKey);
    return cloneOrder(prior);
  }

  private async createOrder(input: CheckoutRequest, requestFingerprint: string): Promise<CustomerOrder> {
    const cart = await this.carts.findById(input.cartId);
    if (!cart) throw new CartNotFoundError(input.cartId);
    if (Date.parse(cart.expiresAt) <= this.clock.now().getTime()) {
      throw new CartExpiredError(input.cartId);
    }
    if (cart.status !== "open") throw new CartNotEditableError(input.cartId);
    if (cart.items.length === 0 || !cart.currency) throw new EmptyCartError(input.cartId);

    // Together, so that an unreachable Inventory is waited for once and not once per item.
    const currentProducts = await Promise.all(cart.items.map((item) => this.products.findCurrentByEan(item.ean)));
    const refreshed = [];
    const changes: Array<{ ean: string; previousMinor: number; currentMinor: number }> = [];
    for (const [index, item] of cart.items.entries()) {
      const current = currentProducts[index]!;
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

    await this.stock.hold(orderId, items);
    try {
      await this.orders.create(order);
    } catch (error) {
      await this.stock.release(orderId);
      throw error;
    }
    await this.carts.save({ ...cart, status: "checked_out", updatedAt: now });
    return cloneOrder(order);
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
