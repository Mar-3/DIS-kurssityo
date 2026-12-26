import type {
  CartItem,
  CustomerOrder,
  Id,
  Payment,
  Product,
  Receipt,
  SaleCompletedEvent,
  ShoppingCart,
} from "../domain/models.js";

export interface ProductCatalogRepository {
  findByEan(ean: string): Promise<Product | null>;
  /** Optional: the whole local catalog, for product pickers. */
  list?(): Promise<Product[]>;
}

export interface CartRepository {
  create(cart: ShoppingCart): Promise<void>;
  findById(cartId: Id): Promise<ShoppingCart | null>;
  save(cart: ShoppingCart): Promise<void>;
  /** Runs work while no other change to the same cart can run. Not reentrant. */
  withLock<T>(cartId: Id, work: () => Promise<T>): Promise<T>;
}

export interface OrderRepository {
  create(order: CustomerOrder): Promise<void>;
  save(order: CustomerOrder): Promise<void>;
  findById(orderId: Id): Promise<CustomerOrder | null>;
  findByIdempotencyKey(scope: string, key: string): Promise<CustomerOrder | null>;
  /** IDs of orders still awaiting payment, oldest first. May leave out orders with a payment in progress. */
  findUnpaidCreatedBefore(cutoff: string, limit: number): Promise<readonly Id[]>;
  /** Unpaid orders with a card payment still in progress that contain any of the products, oldest first, with all their lines. */
  findAwaitingCard(productIds: readonly Id[], limit: number): Promise<ReadonlyArray<{ orderId: Id; items: ReadonlyArray<{ productId: Id; quantity: number }> }>>;
}

export interface PaymentRepository {
  create(payment: Payment): Promise<void>;
  findById(paymentId: Id): Promise<Payment | null>;
  findByOrderId(orderId: Id): Promise<Payment[]>;
  findByIdempotencyKey(scope: string, key: string): Promise<Payment | null>;
  save(payment: Payment): Promise<void>;
}

export interface ReceiptRepository {
  create(receipt: Receipt): Promise<void>;
  findByOrderId(orderId: Id): Promise<Receipt | null>;
  /** Optional: receipts newest first, for receipt history and warehouse billing. */
  list?(): Promise<Receipt[]>;
}

export interface OutboxRepository {
  append(event: SaleCompletedEvent): Promise<void>;
  /** Leases undelivered events that are due, so two workers never take the same one. */
  claimDue(now: string, limit: number): Promise<readonly ClaimedSaleEvent[]>;
  /** Sales Inventory has not confirmed yet, oldest first, whether or not a retry is due. */
  listUndelivered(limit: number): Promise<readonly SaleCompletedEvent[]>;
  markDelivered(eventId: string): Promise<void>;
  recordFailure(eventId: string, errorCode: string, nextAttemptAt: string): Promise<void>;
}

export interface ClaimedSaleEvent {
  readonly event: SaleCompletedEvent;
  readonly attempts: number;
}

export interface SaleRepositories {
  readonly orders: OrderRepository;
  readonly payments: PaymentRepository;
  readonly receipts: ReceiptRepository;
  readonly outbox: OutboxRepository;
}

/** Runs work as one unit while holding a lock on the order, so its payments are handled one at a time. */
export interface SaleTransaction {
  run<T>(orderId: Id, work: (repositories: SaleRepositories) => Promise<T>): Promise<T>;
}

export interface CardPaymentProvider {
  initiate(input: {
    orderId: Id;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<{ providerReference: string; status: "pending" | "processing" | "succeeded" | "failed" }>;
}

export interface InventorySalesPort {
  publish(event: SaleCompletedEvent): Promise<void>;
}

/** Holds Inventory stock for unpaid orders. Methods reject when Inventory cannot answer. */
export interface StockReservationPort {
  /** Holds every line or none, renewing an earlier hold of the same order. Returns what is short; empty means held. */
  reserve(orderId: Id, lines: ReadonlyArray<{ productId: Id; quantity: number }>): Promise<ReadonlyArray<{ productId: Id; available: number }>>;
  release(orderId: Id): Promise<void>;
}

export interface IdGenerator {
  nextId(): Id;
}

export interface Clock {
  now(): Date;
}

export interface CartSnapshot {
  items: CartItem[];
  totalMinor: number;
}
