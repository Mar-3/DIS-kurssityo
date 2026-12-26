import {
  CartExpiredError,
  CartItemNotFoundError,
  CartNotEditableError,
  CartNotFoundError,
  CurrencyMismatchError,
  ProductInactiveError,
} from "../domain/errors.js";
import { calculateCartTotal, calculateLineTotal, assertValidQuantity } from "../domain/money.js";
import type { CartItem, Id, ShoppingCart } from "../domain/models.js";
import type { CartRepository, Clock, IdGenerator } from "./ports.js";
import { ProductLookupService } from "./product-lookup.service.js";

const CART_TTL_MS = 8 * 60 * 60 * 1000;

export class CartService {
  constructor(
    private readonly carts: CartRepository,
    private readonly products: ProductLookupService,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async create(customerId?: Id): Promise<ShoppingCart> {
    const now = this.clock.now();
    const cart: ShoppingCart = {
      id: this.ids.nextId(),
      ...(customerId ? { customerId } : {}),
      status: "open",
      items: [],
      currency: null,
      totalMinor: 0,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + CART_TTL_MS).toISOString(),
    };
    await this.carts.create(cart);
    return copyCart(cart);
  }

  async get(cartId: Id): Promise<ShoppingCart> {
    const cart = await this.loadOpen(cartId);
    return copyCart(cart);
  }

  async addItem(cartId: Id, ean: string, quantity: number): Promise<ShoppingCart> {
    assertValidQuantity(quantity);
    return this.carts.withLock(cartId, () => this.addItemLocked(cartId, ean, quantity));
  }

  private async addItemLocked(cartId: Id, ean: string, quantity: number): Promise<ShoppingCart> {
    const cart = await this.loadOpen(cartId);
    const product = await this.products.findByEan(ean);
    if (!product.active) throw new ProductInactiveError(ean);
    if (cart.currency !== null && cart.currency !== product.currency) {
      throw new CurrencyMismatchError(cart.currency, product.currency);
    }

    const items = [...cart.items];
    const existingIndex = items.findIndex((item) => item.ean === ean);
    const existing = existingIndex < 0 ? undefined : items[existingIndex];
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    assertValidQuantity(nextQuantity);
    const nextItem: CartItem = {
      ean,
      productName: product.name,
      quantity: nextQuantity,
      unitPriceMinor: product.unitPriceMinor,
      lineTotalMinor: calculateLineTotal(nextQuantity, product.unitPriceMinor),
    };
    if (existingIndex < 0) items.push(nextItem);
    else items[existingIndex] = nextItem;

    return this.saveItems(cart, items, product.currency);
  }

  async setQuantity(cartId: Id, ean: string, quantity: number): Promise<ShoppingCart> {
    assertValidQuantity(quantity);
    return this.carts.withLock(cartId, () => this.setQuantityLocked(cartId, ean, quantity));
  }

  private async setQuantityLocked(cartId: Id, ean: string, quantity: number): Promise<ShoppingCart> {
    const cart = await this.loadOpen(cartId);
    const index = cart.items.findIndex((item) => item.ean === ean);
    if (index < 0) throw new CartItemNotFoundError(ean);
    const items = [...cart.items];
    const existing = items[index];
    if (!existing) throw new CartItemNotFoundError(ean);
    items[index] = {
      ...existing,
      quantity,
      lineTotalMinor: calculateLineTotal(quantity, existing.unitPriceMinor),
    };
    return this.saveItems(cart, items, cart.currency);
  }

  async removeItem(cartId: Id, ean: string): Promise<ShoppingCart> {
    return this.carts.withLock(cartId, () => this.removeItemLocked(cartId, ean));
  }

  private async removeItemLocked(cartId: Id, ean: string): Promise<ShoppingCart> {
    const cart = await this.loadOpen(cartId);
    if (!cart.items.some((item) => item.ean === ean)) throw new CartItemNotFoundError(ean);
    const items = cart.items.filter((item) => item.ean !== ean);
    const currency = items.length === 0 ? null : cart.currency;
    return this.saveItems(cart, items, currency);
  }

  /** Moves every line to its current price, after checkout reported PRICE_CHANGED and the cashier accepted it. */
  async refreshPrices(cartId: Id): Promise<ShoppingCart> {
    return this.carts.withLock(cartId, () => this.refreshPricesLocked(cartId));
  }

  private async refreshPricesLocked(cartId: Id): Promise<ShoppingCart> {
    const cart = await this.loadOpen(cartId);
    const items: CartItem[] = [];
    let currency: string | null = null;
    // The same source checkout confirms prices against, so the refreshed cart is accepted there.
    const products = await Promise.all(cart.items.map((item) => this.products.findCurrentByEan(item.ean)));
    for (const [index, item] of cart.items.entries()) {
      const product = products[index]!;
      if (!product.active) throw new ProductInactiveError(item.ean);
      if (currency !== null && currency !== product.currency) throw new CurrencyMismatchError(currency, product.currency);
      currency = product.currency;
      items.push({
        ...item,
        productName: product.name,
        unitPriceMinor: product.unitPriceMinor,
        lineTotalMinor: calculateLineTotal(item.quantity, product.unitPriceMinor),
      });
    }
    return this.saveItems(cart, items, currency);
  }

  private async loadOpen(cartId: Id): Promise<ShoppingCart> {
    const cart = await this.carts.findById(cartId);
    if (!cart) throw new CartNotFoundError(cartId);
    if (Date.parse(cart.expiresAt) <= this.clock.now().getTime()) throw new CartExpiredError(cartId);
    if (cart.status !== "open") throw new CartNotEditableError(cartId);
    return cart;
  }

  private async saveItems(
    cart: ShoppingCart,
    items: CartItem[],
    currency: string | null,
  ): Promise<ShoppingCart> {
    const now = this.clock.now().toISOString();
    const updated: ShoppingCart = {
      ...cart,
      items,
      currency,
      totalMinor: calculateCartTotal(items),
      updatedAt: now,
    };
    await this.carts.save(updated);
    return copyCart(updated);
  }
}

function copyCart(cart: ShoppingCart): ShoppingCart {
  return { ...cart, items: cart.items.map((item) => ({ ...item })) };
}
