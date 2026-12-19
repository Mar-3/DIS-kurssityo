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
}

export interface OrderRepository {
  create(order: CustomerOrder): Promise<void>;
  save(order: CustomerOrder): Promise<void>;
  findById(orderId: Id): Promise<CustomerOrder | null>;
  findByIdempotencyKey(scope: string, key: string): Promise<CustomerOrder | null>;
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
  // Durable adapters will expose claim/retry/acknowledgement operations here.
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
