import type { AuditRecorder } from "../../shared/contracts/audit-event.js";
import type {
  CardPaymentProvider,
  CartRepository,
  Clock,
  IdGenerator,
  InventorySalesPort,
  OrderRepository,
  OutboxRepository,
  PaymentRepository,
  ProductCatalogRepository,
  ReceiptRepository,
  SaleTransaction,
  StockReservationPort,
} from "./application/ports.js";
import { CartService } from "./application/cart.service.js";
import { CheckoutService } from "./application/checkout.service.js";
import { OrderCancellationService } from "./application/order-cancellation.service.js";
import { PaymentService } from "./application/payment.service.js";
import { ProductLookupService } from "./application/product-lookup.service.js";
import { ReceiptService } from "./application/receipt.service.js";
import { SaleCompletionService } from "./application/sale-completion.service.js";
import { StockHold } from "./application/stock-hold.js";
import {
  MemoryCardPaymentProvider,
  MemoryCartRepository,
  MemoryOrderRepository,
  MemoryOutboxRepository,
  MemoryPaymentRepository,
  MemoryProductCatalogRepository,
  MemoryReceiptRepository,
  MemorySaleTransaction,
} from "./infrastructure/memory/memory-repositories.js";
import { sampleProducts } from "./infrastructure/memory/fixtures.js";

export interface SalesModuleOptions {
  ids?: IdGenerator;
  clock?: Clock;
  productCatalog?: ProductCatalogRepository;
  cartRepository?: CartRepository;
  orderRepository?: OrderRepository;
  paymentRepository?: PaymentRepository;
  receiptRepository?: ReceiptRepository;
  outboxRepository?: OutboxRepository;
  cardPaymentProvider?: CardPaymentProvider;
  inventorySalesPort?: InventorySalesPort;
  /** Must cover the same storage as the repositories above; defaults to an in-process lock. */
  saleTransaction?: SaleTransaction;
  stockReservations?: StockReservationPort;
  /** Inventory's own product data. Checkout confirms prices here because productCatalog can be out of date. */
  catalogSource?: Pick<ProductCatalogRepository, "findByEan">;
  /** Receives orders and payments made through the HTTP routes. */
  auditRecorder?: AuditRecorder;
}

export function createSalesModule(options: SalesModuleOptions = {}) {
  const ids = options.ids ?? systemIds;
  const clock = options.clock ?? systemClock;
  const productCatalog = options.productCatalog ?? new MemoryProductCatalogRepository(sampleProducts);
  const cartRepository = options.cartRepository ?? new MemoryCartRepository();
  const paymentRepository = options.paymentRepository ?? new MemoryPaymentRepository();
  const orderRepository = options.orderRepository ?? new MemoryOrderRepository(paymentRepository);
  const receiptRepository = options.receiptRepository ?? new MemoryReceiptRepository();
  const outboxRepository = options.outboxRepository ?? new MemoryOutboxRepository();
  const cardPaymentProvider = options.cardPaymentProvider ?? new MemoryCardPaymentProvider();
  const productLookup = new ProductLookupService(productCatalog, options.catalogSource);
  const carts = new CartService(cartRepository, productLookup, ids, clock);
  const stockHold = new StockHold(options.stockReservations, outboxRepository, orderRepository);
  const checkout = new CheckoutService(cartRepository, orderRepository, productLookup, ids, clock, stockHold);
  const saleTransaction = options.saleTransaction ?? new MemorySaleTransaction({
    orders: orderRepository, payments: paymentRepository, receipts: receiptRepository, outbox: outboxRepository,
  });
  const completion = new SaleCompletionService(orderRepository, paymentRepository, receiptRepository, outboxRepository, ids, clock, options.inventorySalesPort, saleTransaction);
  const payments = new PaymentService(orderRepository, paymentRepository, ids, clock, completion, cardPaymentProvider, stockHold);
  const cancellation = new OrderCancellationService(orderRepository, saleTransaction, clock, stockHold);
  const receipts = new ReceiptService(orderRepository, receiptRepository);

  return {
    productCatalog,
    cartRepository,
    orderRepository,
    paymentRepository,
    receiptRepository,
    outboxRepository,
    productLookup,
    carts,
    checkout,
    payments,
    cancellation,
    receipts,
  };
}

const systemClock: Clock = { now: () => new Date() };
const systemIds: IdGenerator = { nextId: () => globalThis.crypto.randomUUID() };
