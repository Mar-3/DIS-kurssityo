import type {
  CartRepository,
  CardPaymentProvider,
  OrderRepository,
  OutboxRepository,
  PaymentRepository,
  ProductCatalogRepository,
  ReceiptRepository,
  SaleRepositories,
  SaleTransaction,
} from "../../application/ports.js";
import type { CartItem, CustomerOrder, Id, Payment, Product, Receipt, SaleCompletedEvent, ShoppingCart } from "../../domain/models.js";

export class MemoryProductCatalogRepository implements ProductCatalogRepository {
  private readonly products: Map<string, Product>;

  constructor(products: readonly Product[]) {
    this.products = new Map(products.map((product) => [product.ean, { ...product }]));
  }

  async findByEan(ean: string): Promise<Product | null> {
    const product = this.products.get(ean);
    return product ? { ...product } : null;
  }

  async replace(product: Product): Promise<void> {
    // Keyed by EAN: drop the old entry when Inventory changes a product's EAN.
    for (const [ean, current] of this.products) {
      if (current.productId === product.productId && ean !== product.ean) this.products.delete(ean);
    }
    this.products.set(product.ean, { ...product });
  }

  async list(): Promise<Product[]> {
    return [...this.products.values()].map((product) => ({ ...product })).sort((left, right) => left.name.localeCompare(right.name));
  }
}

/** Runs work for the same key one at a time, in arrival order. */
class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(work);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

export class MemoryCartRepository implements CartRepository {
  private readonly carts = new Map<Id, ShoppingCart>();
  private readonly locks = new KeyedLock();

  withLock<T>(cartId: Id, work: () => Promise<T>): Promise<T> {
    return this.locks.run(cartId, work);
  }

  async create(cart: ShoppingCart): Promise<void> {
    this.carts.set(cart.id, cloneCart(cart));
  }

  async findById(cartId: Id): Promise<ShoppingCart | null> {
    const cart = this.carts.get(cartId);
    return cart ? cloneCart(cart) : null;
  }

  async save(cart: ShoppingCart): Promise<void> {
    this.carts.set(cart.id, cloneCart(cart));
  }
}

export class MemoryOrderRepository implements OrderRepository {
  private readonly orders = new Map<Id, CustomerOrder>();

  /** Without payments, no order counts as awaiting a card payment. */
  constructor(private readonly payments?: Pick<PaymentRepository, "findByOrderId">) {}

  async create(order: CustomerOrder): Promise<void> {
    this.orders.set(order.id, cloneOrder(order));
  }

  async findById(orderId: Id): Promise<CustomerOrder | null> {
    const order = this.orders.get(orderId);
    return order ? cloneOrder(order) : null;
  }

  async findByIdempotencyKey(scope: string, key: string): Promise<CustomerOrder | null> {
    const order = [...this.orders.values()].find((candidate) => candidate.employeeId === scope && candidate.idempotencyKey === key);
    return order ? cloneOrder(order) : null;
  }

  async findUnpaidCreatedBefore(cutoff: string, limit: number): Promise<readonly Id[]> {
    return [...this.orders.values()]
      .filter((order) => order.status === "pending_payment" && order.createdAt < cutoff)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .slice(0, limit)
      .map((order) => order.id);
  }

  async findAwaitingCard(productIds: readonly Id[], limit: number) {
    const awaiting: Array<{ orderId: Id; items: Array<{ productId: Id; quantity: number }> }> = [];
    const candidates = [...this.orders.values()]
      .filter((order) => order.status === "pending_payment" && order.items.some((item) => productIds.includes(item.productId)))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    for (const order of candidates) {
      if (awaiting.length === limit) break;
      const payments = (await this.payments?.findByOrderId(order.id)) ?? [];
      if (!payments.some(({ status }) => status === "pending" || status === "processing")) continue;
      awaiting.push({ orderId: order.id, items: order.items.map(({ productId, quantity }) => ({ productId, quantity })) });
    }
    return awaiting;
  }

  async save(order: CustomerOrder): Promise<void> {
    this.orders.set(order.id, cloneOrder(order));
  }
}

export class MemoryPaymentRepository implements PaymentRepository {
  private readonly payments = new Map<Id, Payment>();

  async create(payment: Payment): Promise<void> {
    this.payments.set(payment.id, { ...payment });
  }

  async findById(paymentId: Id): Promise<Payment | null> {
    const payment = this.payments.get(paymentId);
    return payment ? { ...payment } : null;
  }

  async findByOrderId(orderId: Id): Promise<Payment[]> {
    return [...this.payments.values()].filter((payment) => payment.orderId === orderId).map((payment) => ({ ...payment }));
  }

  async findByIdempotencyKey(scope: string, key: string): Promise<Payment | null> {
    const payment = [...this.payments.values()].find((candidate) => candidate.idempotencyScope === scope && candidate.idempotencyKey === key);
    return payment ? { ...payment } : null;
  }

  async save(payment: Payment): Promise<void> {
    this.payments.set(payment.id, { ...payment });
  }
}

export class MemoryReceiptRepository implements ReceiptRepository {
  private readonly receipts = new Map<Id, Receipt>();

  async create(receipt: Receipt): Promise<void> {
    this.receipts.set(receipt.orderId, cloneReceipt(receipt));
  }

  async findByOrderId(orderId: Id): Promise<Receipt | null> {
    const receipt = this.receipts.get(orderId);
    return receipt ? cloneReceipt(receipt) : null;
  }

  async list(): Promise<Receipt[]> {
    return [...this.receipts.values()].map(cloneReceipt).sort((left, right) => right.issuedAt.localeCompare(left.issuedAt));
  }
}

/** Runs one unit of work per order at a time. Volatile, and it cannot roll back like PostgreSQL. */
export class MemorySaleTransaction implements SaleTransaction {
  private readonly locks = new KeyedLock();

  constructor(private readonly repositories: SaleRepositories) {}

  run<T>(orderId: Id, work: (repositories: SaleRepositories) => Promise<T>): Promise<T> {
    return this.locks.run(orderId, () => work(this.repositories));
  }
}

export class MemoryOutboxRepository implements OutboxRepository {
  private readonly events = new Map<Id, SaleCompletedEvent>();
  private readonly undelivered = new Map<Id, { attempts: number; dueAt: string }>();

  async append(event: SaleCompletedEvent): Promise<void> {
    if (this.events.has(event.eventId)) return;
    this.events.set(event.eventId, { ...event, items: event.items.map((item) => ({ ...item })) });
    this.undelivered.set(event.eventId, { attempts: 0, dueAt: "" });
  }

  async claimDue(now: string, limit: number) {
    const leaseUntil = new Date(Date.parse(now) + 60_000).toISOString();
    return [...this.undelivered].filter(([, entry]) => entry.dueAt <= now).slice(0, limit).map(([eventId, entry]) => {
      const attempts = entry.attempts + 1;
      this.undelivered.set(eventId, { attempts, dueAt: leaseUntil });
      return { event: this.events.get(eventId)!, attempts };
    });
  }

  async listUndelivered(limit: number): Promise<SaleCompletedEvent[]> {
    return [...this.undelivered.keys()].slice(0, limit).map((eventId) => this.events.get(eventId)!);
  }

  async markDelivered(eventId: string): Promise<void> {
    this.undelivered.delete(eventId);
  }

  async recordFailure(eventId: string, _errorCode: string, nextAttemptAt: string): Promise<void> {
    const entry = this.undelivered.get(eventId);
    if (entry) this.undelivered.set(eventId, { ...entry, dueAt: nextAttemptAt });
  }

  async list(): Promise<SaleCompletedEvent[]> {
    return [...this.events.values()].map((event) => ({ ...event, items: event.items.map((item) => ({ ...item })) }));
  }
}

export class MemoryCardPaymentProvider implements CardPaymentProvider {
  constructor(private readonly result: "pending" | "processing" | "succeeded" | "failed" = "pending") {}

  async initiate(input: { orderId: Id; amountMinor: number; currency: string; idempotencyKey: string }) {
    return {
      providerReference: `mock-${input.orderId}-${input.idempotencyKey}`,
      status: this.result,
    };
  }
}

function cloneCart(cart: ShoppingCart): ShoppingCart {
  return { ...cart, items: cart.items.map((item: CartItem) => ({ ...item })) };
}

function cloneOrder(order: CustomerOrder): CustomerOrder {
  return { ...order, items: order.items.map((item) => ({ ...item })) };
}

function cloneReceipt(receipt: Receipt): Receipt {
  return { ...receipt, items: receipt.items.map((item) => ({ ...item })) };
}
