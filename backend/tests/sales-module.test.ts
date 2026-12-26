import assert from "node:assert/strict";
import test from "node:test";
import { createSalesModule } from "../src/modules/sales/composition.js";
import { PaymentService } from "../src/modules/sales/application/payment.service.js";
import { SaleCompletionService } from "../src/modules/sales/application/sale-completion.service.js";
import {
  CartExpiredError,
  CartItemNotFoundError,
  CurrencyMismatchError,
  EmptyCartError,
  IdempotencyConflictError,
  InsufficientCashError,
  InvalidEanError,
  InvalidPriceError,
  InvalidQuantityError,
  OrderNotCancellableError,
  OrderNotFoundError,
  OrderNotPayableError,
  PaymentInProgressError,
  PaymentProviderUnavailableError,
  PriceChangedError,
  ProductInactiveError,
  ProductNotFoundError,
} from "../src/modules/sales/domain/errors.js";
import { assertValidEan, isValidEan } from "../src/modules/sales/domain/ean.js";
import { calculateCartTotal, calculateLineTotal } from "../src/modules/sales/domain/money.js";
import type { Clock, IdGenerator } from "../src/modules/sales/application/ports.js";
import type { Product } from "../src/modules/sales/domain/models.js";
import { sampleProducts } from "../src/modules/sales/infrastructure/memory/fixtures.js";
import {
  MemoryCardPaymentProvider,
  MemoryProductCatalogRepository,
} from "../src/modules/sales/infrastructure/memory/memory-repositories.js";

const EAN = "4006381333931";
const OTHER_EAN = "5901234123457";
const NOW = new Date("2026-01-02T03:04:05.000Z");

function fixture(products: readonly Product[] = sampleProducts) {
  let time = new Date(NOW);
  let nextId = 0;
  const clock: Clock = { now: () => new Date(time) };
  const ids: IdGenerator = { nextId: () => `test-id-${++nextId}` };
  const catalog = new MemoryProductCatalogRepository(products);
  const sales = createSalesModule({ clock, ids, productCatalog: catalog });
  return {
    ...sales,
    catalog,
    advanceTime(milliseconds: number) {
      time = new Date(time.getTime() + milliseconds);
    },
  };
}

async function createOrder(sales: ReturnType<typeof createSalesModule>) {
  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, EAN, 2);
  return sales.checkout.checkout({
    cartId: cart.id,
    customerId: "customer-1",
    employeeId: "employee-1",
    idempotencyKey: "checkout-1",
  });
}

test("EAN validation accepts valid EAN-8 and EAN-13 values and rejects malformed values", () => {
  assert.equal(isValidEan(EAN), true);
  assert.equal(isValidEan("96385074"), true);
  assert.equal(isValidEan("4006381333932"), false);
  assert.equal(isValidEan("1234567"), false);
  assert.equal(isValidEan("40063813339a1"), false);
  assert.throws(() => assertValidEan("invalid"), InvalidEanError);
});

test("money helpers validate safe quantities and prices and detect overflow", () => {
  assert.equal(calculateLineTotal(3, 125), 375);
  assert.equal(calculateCartTotal([
    { ean: EAN, productName: "Coffee", quantity: 2, unitPriceMinor: 649, lineTotalMinor: 1298 },
    { ean: OTHER_EAN, productName: "Bread", quantity: 1, unitPriceMinor: 329, lineTotalMinor: 329 },
  ]), 1627);
  assert.throws(() => calculateLineTotal(0, 100), InvalidQuantityError);
  assert.throws(() => calculateLineTotal(1.5, 100), InvalidQuantityError);
  assert.throws(() => calculateLineTotal(1, -1), InvalidPriceError);
  assert.throws(() => calculateLineTotal(10_000, Number.MAX_SAFE_INTEGER), /outside the supported safe integer range/);
  assert.throws(() => calculateCartTotal([
    { ean: EAN, productName: "A", quantity: 1, unitPriceMinor: 1, lineTotalMinor: Number.MAX_SAFE_INTEGER },
    { ean: EAN, productName: "B", quantity: 1, unitPriceMinor: 1, lineTotalMinor: 1 },
  ]), /outside the supported safe integer range/);
});

test("product lookup validates EAN, returns a copy, and reports missing products", async () => {
  const sales = fixture();
  const product = await sales.productLookup.findByEan(EAN);
  product.name = "mutated copy";
  assert.equal((await sales.productLookup.findByEan(EAN)).name, "Organic coffee beans 250 g");
  await assert.rejects(sales.productLookup.findByEan("bad-ean"), InvalidEanError);
  await assert.rejects(sales.productLookup.findByEan("4006381333924"), ProductNotFoundError);
});

test("cart creation sets its expiry and adding the same product updates quantity and total", async () => {
  const sales = fixture();
  const cart = await sales.carts.create("customer-1");
  assert.equal(cart.status, "open");
  assert.equal(cart.totalMinor, 0);
  assert.equal(cart.expiresAt, "2026-01-02T11:04:05.000Z");

  const firstUpdate = await sales.carts.addItem(cart.id, EAN, 2);
  const secondUpdate = await sales.carts.addItem(cart.id, EAN, 3);
  assert.equal(secondUpdate.items.length, 1);
  assert.equal(secondUpdate.items[0]?.quantity, 5);
  assert.equal(secondUpdate.items[0]?.lineTotalMinor, 3245);
  assert.equal(secondUpdate.totalMinor, 3245);
  assert.equal(firstUpdate.items[0]?.quantity, 2, "returned carts are independent snapshots");
});

test("cart rejects invalid, inactive, missing, and mixed-currency products", async () => {
  const products: Product[] = [
    ...sampleProducts,
    { productId: "product-5", ean: "4006381333955", name: "Imported product", unitPriceMinor: 200, currency: "USD", active: true },
    { productId: "product-6", ean: "4006381333948", name: "Inactive product", unitPriceMinor: 100, currency: "EUR", active: false },
  ];
  const sales = fixture(products);
  const cart = await sales.carts.create();
  await assert.rejects(sales.carts.addItem(cart.id, "bad", 1), InvalidEanError);
  await assert.rejects(sales.carts.addItem(cart.id, "4006381333948", 1), ProductInactiveError);
  await assert.rejects(sales.carts.addItem(cart.id, "4006381333924", 1), ProductNotFoundError);
  await sales.carts.addItem(cart.id, EAN, 1);
  await assert.rejects(sales.carts.addItem(cart.id, "4006381333955", 1), CurrencyMismatchError);
  await assert.rejects(sales.carts.addItem(cart.id, EAN, 10_000), InvalidQuantityError);
});

test("cart can change and remove items and clears currency after its last item is removed", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, EAN, 2);
  await sales.carts.addItem(cart.id, OTHER_EAN, 1);
  const changed = await sales.carts.setQuantity(cart.id, EAN, 1);
  assert.equal(changed.totalMinor, 978);
  const removedOne = await sales.carts.removeItem(cart.id, OTHER_EAN);
  assert.equal(removedOne.items.length, 1);
  const emptied = await sales.carts.removeItem(cart.id, EAN);
  assert.deepEqual(emptied.items, []);
  assert.equal(emptied.currency, null);
  assert.equal(emptied.totalMinor, 0);
  await assert.rejects(sales.carts.setQuantity(cart.id, EAN, 1), CartItemNotFoundError);
});

test("expired carts cannot be read or changed", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  sales.advanceTime(8 * 60 * 60 * 1000);
  await assert.rejects(sales.carts.get(cart.id), CartExpiredError);
  await assert.rejects(sales.carts.addItem(cart.id, EAN, 1), CartExpiredError);
});

test("checkout creates an order snapshot and marks the cart checked out", async () => {
  const sales = fixture();
  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, EAN, 2);
  const order = await sales.checkout.checkout({
    cartId: cart.id,
    customerId: "customer-1",
    employeeId: "employee-1",
    idempotencyKey: "checkout-1",
  });

  assert.equal(order.status, "pending_payment");
  assert.equal(order.totalMinor, 1298);
  assert.equal(order.items[0]?.productName, "Organic coffee beans 250 g");
  assert.equal((await sales.cartRepository.findById(cart.id))?.status, "checked_out");
  assert.deepEqual(await sales.checkout.get(order.id), order);
});

test("checkout is idempotent for a matching request and rejects key reuse for a different request", async () => {
  const sales = fixture();
  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, EAN, 1);
  const request = { cartId: cart.id, customerId: "customer-1", employeeId: "employee-1", idempotencyKey: "same-key" };
  const first = await sales.checkout.checkout(request);
  const retry = await sales.checkout.checkout(request);
  assert.deepEqual(retry, first);

  await assert.rejects(sales.checkout.checkout({ ...request, customerId: "customer-2" }), IdempotencyConflictError);
});

test("checkout refuses empty carts and carts whose catalog price changed", async () => {
  const sales = fixture();
  const empty = await sales.carts.create("customer-1");
  await assert.rejects(sales.checkout.checkout({
    cartId: empty.id,
    customerId: "customer-1",
    employeeId: "employee-1",
    idempotencyKey: "empty-key",
  }), EmptyCartError);

  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, EAN, 1);
  await sales.catalog.replace({ productId: "product-1", ean: EAN, name: "Organic coffee beans 250 g", unitPriceMinor: 700, currency: "EUR", active: true });
  await assert.rejects(sales.checkout.checkout({
    cartId: cart.id,
    customerId: "customer-1",
    employeeId: "employee-1",
    idempotencyKey: "changed-price",
  }), PriceChangedError);
});

test("cash payment records change, completes the order, issues a receipt, and publishes one event", async () => {
  const sales = fixture();
  const order = await createOrder(sales);
  const result = await sales.payments.confirmCash(order.id, 1500, "cash-1");

  assert.equal(result.payment.status, "succeeded");
  assert.equal(result.payment.amountMinor, 1298);
  assert.equal(result.payment.changeMinor, 202);
  assert.equal(result.receipt.totalMinor, 1298);
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
  assert.equal((await sales.receipts.getByOrderId(order.id)).receiptNumber, result.receipt.receiptNumber);
  assert.equal((await sales.outboxRepository.list()).length, 1);

  const retry = await sales.payments.confirmCash(order.id, 1500, "cash-1");
  assert.deepEqual(retry, result);
  assert.equal((await sales.outboxRepository.list()).length, 1, "completion event append is idempotent");
});

test("cash payment rejects insufficient tender and conflicting idempotency-key reuse", async () => {
  const sales = fixture();
  const order = await createOrder(sales);
  await assert.rejects(sales.payments.confirmCash(order.id, 100, "cash-low"), InsufficientCashError);

  await sales.payments.confirmCash(order.id, 1300, "cash-ok");
  await assert.rejects(sales.payments.confirmCash(order.id, 1400, "cash-ok"), IdempotencyConflictError);
});

test("card payments can be started and completed by a provider outcome", async () => {
  let nextId = 0;
  const sales = createSalesModule({
    ids: { nextId: () => `card-id-${++nextId}` },
    clock: { now: () => new Date(NOW) },
    cardPaymentProvider: new MemoryCardPaymentProvider("processing"),
  });
  const order = await createOrder(sales);
  const pending = await sales.payments.beginCard(order.id, "card-1");
  assert.equal(pending.status, "processing");

  const completedPayment = await sales.payments.applyCardOutcome(pending.id, "succeeded");
  assert.equal(completedPayment.status, "succeeded");
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
  assert.equal((await sales.receipts.getByOrderId(order.id)).paymentMethod, "card");
});

test("card payment reports unavailable when no provider is configured", async () => {
  const sales = fixture();
  const order = await createOrder(sales);
  let nextId = 0;
  const ids = { nextId: () => `unavailable-id-${++nextId}` };
  const clock = { now: () => new Date(NOW) };
  const completion = new SaleCompletionService(
    sales.orderRepository,
    sales.paymentRepository,
    sales.receiptRepository,
    sales.outboxRepository,
    ids,
    clock,
  );
  const payments = new PaymentService(
    sales.orderRepository,
    sales.paymentRepository,
    ids,
    clock,
    completion,
  );
  await assert.rejects(payments.beginCard(order.id, "card-unavailable"), PaymentProviderUnavailableError);
});

test("receipt lookup distinguishes missing orders from orders without a completed sale", async () => {
  const sales = fixture();
  await assert.rejects(sales.receipts.getByOrderId("missing"), OrderNotFoundError);
  const order = await createOrder(sales);
  await assert.rejects(sales.receipts.getByOrderId(order.id), /has not completed payment/);
});

test("an unpaid order can be cancelled once and then not paid; a paid order cannot be cancelled", async () => {
  const sales = fixture();
  const order = await createOrder(sales);
  const card = await sales.payments.beginCard(order.id, "card-1");
  await assert.rejects(sales.cancellation.cancel(order.id), PaymentInProgressError, "the card may still be charged");
  await sales.payments.applyCardOutcome(card.id, "cancelled");
  assert.equal((await sales.cancellation.cancel(order.id)).status, "cancelled");
  assert.equal((await sales.cancellation.cancel(order.id)).status, "cancelled", "repeating is harmless");
  await assert.rejects(sales.payments.confirmCash(order.id, 5000, "cash-1"), OrderNotPayableError);
  await assert.rejects(sales.cancellation.cancel("missing"), OrderNotFoundError);

  const paid = fixture();
  const paidOrder = await createOrder(paid);
  await paid.payments.confirmCash(paidOrder.id, 5000, "cash-1");
  await assert.rejects(paid.cancellation.cancel(paidOrder.id), OrderNotCancellableError);
});

test("unpaid orders expire after a day, except while a card payment is in progress", async () => {
  const sales = fixture();
  const order = await createOrder(sales);
  sales.advanceTime(24 * 60 * 60 * 1000);
  assert.equal(await sales.cancellation.expireUnpaid(), 0);
  sales.advanceTime(1);
  const card = await sales.payments.beginCard(order.id, "card-1");
  assert.equal(await sales.cancellation.expireUnpaid(), 0);
  await sales.payments.applyCardOutcome(card.id, "failed");
  assert.equal(await sales.cancellation.expireUnpaid(), 1);
  assert.equal((await sales.checkout.get(order.id))?.status, "cancelled");
});

test("receipt lines carry the product ID that was sold", async () => {
  const sales = fixture();
  const order = await createOrder(sales);
  const { receipt } = await sales.payments.confirmCash(order.id, 5000, "cash-1");
  assert.equal(receipt.items[0]?.productId, "product-1");
});

test("cancelling an order releases its reserved stock", async () => {
  const released: string[] = [];
  const sales = createSalesModule({ stockReservations: { async reserve() { return []; }, async release(orderId) { released.push(orderId); } } });
  const order = await createOrder(sales);
  assert.deepEqual(released, []);
  await sales.cancellation.cancel(order.id);
  assert.deepEqual(released, [order.id]);
});

test("after a price change the cart can be refreshed and checked out at the new price", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, EAN, 2);
  await sales.catalog.replace({ productId: "product-1", ean: EAN, name: "Organic coffee beans 250 g", unitPriceMinor: 700, currency: "EUR", active: true });
  const request = { cartId: cart.id, customerId: "walk-in", employeeId: "employee-1", idempotencyKey: "refresh" };
  await assert.rejects(sales.checkout.checkout(request), PriceChangedError);
  assert.equal((await sales.carts.refreshPrices(cart.id)).totalMinor, 1400);
  assert.equal((await sales.checkout.checkout(request)).totalMinor, 1400);
});
