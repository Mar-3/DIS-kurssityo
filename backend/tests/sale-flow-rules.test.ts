/**
 * Business rules of a sale: cart → checkout → payment → receipt → stock deduction.
 * Complements sales-module.test.ts with lifecycle edge cases and wires the Sales
 * module to the real Inventory consumer, so a completed sale is checked on both sides.
 * In-memory only; no PostgreSQL needed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createSalesModule } from "../src/modules/sales/composition.js";
import {
  CartExpiredError,
  CartNotEditableError,
  InsufficientStockError,
  OrderNotFoundError,
  OrderNotPayableError,
  PaymentAlreadyFinalError,
  PaymentInProgressError,
  PriceChangedError,
  ProductInactiveError,
  SaleNotCompletedError,
} from "../src/modules/sales/domain/errors.js";
import type { Clock, IdGenerator } from "../src/modules/sales/application/ports.js";
import type { Product as SalesProduct, SaleCompletedEvent } from "../src/modules/sales/domain/models.js";
import { SalesOutboxDispatcher } from "../src/modules/sales/application/sales-outbox.dispatcher.js";
import { withTimeLimit } from "../src/shared/time-limit.js";
import { DependencyUnavailableError } from "../src/shared/errors/app-error.js";
import { sampleProducts } from "../src/modules/sales/infrastructure/memory/fixtures.js";
import { MemoryCardPaymentProvider, MemoryProductCatalogRepository } from "../src/modules/sales/infrastructure/memory/memory-repositories.js";
import { DefaultInventoryService } from "../src/modules/inventory/application/inventory.service.js";
import { SaleCompletedConsumer } from "../src/modules/inventory/application/sale-completed.consumer.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/infrastructure/memory/inventory.repository.js";
import { calculatePricing } from "../src/modules/inventory/domain/pricing.js";

const COFFEE = "4006381333931"; // product-1, 6.49 EUR
const BREAD = "5901234123457"; // product-2, 3.29 EUR
const WATER = "96385074"; // product-3, 1.19 EUR
const NOW = new Date("2026-03-04T10:00:00.000Z");
const CART_LIFETIME_MS = 8 * 60 * 60 * 1000;

function salesFixture(options: { cardResult?: "pending" | "processing" | "succeeded" | "failed"; products?: readonly SalesProduct[]; inventory?: { publish(event: SaleCompletedEvent): Promise<void> } } = {}) {
  let time = new Date(NOW);
  let nextId = 0;
  const clock: Clock = { now: () => new Date(time) };
  const ids: IdGenerator = { nextId: () => `id-${++nextId}` };
  const catalog = new MemoryProductCatalogRepository(options.products ?? sampleProducts);
  const sales = createSalesModule({
    clock,
    ids,
    productCatalog: catalog,
    cardPaymentProvider: new MemoryCardPaymentProvider(options.cardResult ?? "processing"),
    ...(options.inventory ? { inventorySalesPort: options.inventory } : {}),
  });
  return {
    ...sales,
    catalog,
    advanceTime(milliseconds: number) { time = new Date(time.getTime() + milliseconds); },
    async order(lines: ReadonlyArray<readonly [string, number]>, key = `checkout-${nextId}`, employeeId = "employee-4") {
      const cart = await sales.carts.create("customer-1");
      for (const [ean, quantity] of lines) await sales.carts.addItem(cart.id, ean, quantity);
      return sales.checkout.checkout({ cartId: cart.id, customerId: "customer-1", employeeId, idempotencyKey: key });
    },
  };
}

// ---------------------------------------------------------------- cart and checkout

test("order total is the sum of every line's quantity times unit price", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 2], [BREAD, 3], [WATER, 1]]);
  assert.equal(order.totalMinor, 2 * 649 + 3 * 329 + 119);
  assert.equal(order.subtotalMinor, order.totalMinor);
  assert.deepEqual(order.items.map((item) => item.lineTotalMinor), [1298, 987, 119]);
  assert.deepEqual(order.items.map((item) => item.productId), ["product-1", "product-2", "product-3"]);
});

test("a checked-out cart is locked: no new items and no second order", async () => {
  const sales = salesFixture();
  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const request = { cartId: cart.id, customerId: "customer-1", employeeId: "employee-4", idempotencyKey: "first" };
  await sales.checkout.checkout(request);
  await assert.rejects(sales.carts.addItem(cart.id, BREAD, 1), CartNotEditableError);
  await assert.rejects(sales.carts.removeItem(cart.id, COFFEE), CartNotEditableError);
  await assert.rejects(sales.checkout.checkout({ ...request, idempotencyKey: "second" }), CartNotEditableError);
});

test("a cart expires exactly eight hours after it was opened", async () => {
  const sales = salesFixture();
  const stillOpen = await sales.carts.create("customer-1");
  await sales.carts.addItem(stillOpen.id, COFFEE, 1);
  const expiring = await sales.carts.create("customer-1");
  await sales.carts.addItem(expiring.id, COFFEE, 1);

  sales.advanceTime(CART_LIFETIME_MS - 1);
  const order = await sales.checkout.checkout({ cartId: stillOpen.id, customerId: "customer-1", employeeId: "employee-4", idempotencyKey: "just-in-time" });
  assert.equal(order.status, "pending_payment");

  sales.advanceTime(1);
  await assert.rejects(sales.checkout.checkout({ cartId: expiring.id, customerId: "customer-1", employeeId: "employee-4", idempotencyKey: "too-late" }), CartExpiredError);
});

test("checkout refuses a product that was taken off sale after it was scanned, and keeps the cart open", async () => {
  const sales = salesFixture();
  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, COFFEE, 1);
  await sales.catalog.replace({ ...sampleProducts[0]!, active: false });
  await assert.rejects(
    sales.checkout.checkout({ cartId: cart.id, customerId: "customer-1", employeeId: "employee-4", idempotencyKey: "inactive" }),
    ProductInactiveError,
  );
  assert.equal((await sales.carts.get(cart.id)).status, "open");
  assert.equal((await sales.orderRepository.findByIdempotencyKey("employee-4", "inactive")), null, "no order was created");
});

test("a price change reports every changed line and creates no order", async () => {
  const sales = salesFixture();
  const cart = await sales.carts.create("customer-1");
  await sales.carts.addItem(cart.id, COFFEE, 1);
  await sales.carts.addItem(cart.id, BREAD, 1);
  await sales.carts.addItem(cart.id, WATER, 1);
  await sales.catalog.replace({ ...sampleProducts[0]!, unitPriceMinor: 699 });
  await sales.catalog.replace({ ...sampleProducts[2]!, unitPriceMinor: 99 });
  const error = await sales.checkout.checkout({ cartId: cart.id, customerId: "customer-1", employeeId: "employee-4", idempotencyKey: "changed" })
    .then(() => assert.fail("checkout should fail"), (caught: unknown) => caught);
  assert(error instanceof PriceChangedError);
  assert.deepEqual(error.details, { changes: [
    { ean: COFFEE, previousMinor: 649, currentMinor: 699 },
    { ean: WATER, previousMinor: 119, currentMinor: 99 },
  ] });
  assert.equal((await sales.carts.get(cart.id)).status, "open");
});

test("idempotency keys are scoped per employee", async () => {
  const sales = salesFixture();
  const first = await sales.order([[COFFEE, 1]], "shared-key", "employee-4");
  const second = await sales.order([[BREAD, 1]], "shared-key", "employee-9");
  assert.notEqual(first.id, second.id, "two cashiers using the same key create two orders");
});

test("the order keeps its checkout prices even if the catalog changes before payment", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 2]]);
  await sales.catalog.replace({ ...sampleProducts[0]!, unitPriceMinor: 999 });
  const { payment, receipt } = await sales.payments.confirmCash(order.id, 2000, "cash");
  assert.equal(payment.amountMinor, 1298);
  assert.equal(receipt.totalMinor, 1298);
  assert.equal(receipt.items[0]?.unitPriceMinor, 649);
});

// ---------------------------------------------------------------- payment

test("exact cash gives zero change", async () => {
  const sales = salesFixture();
  const order = await sales.order([[BREAD, 1]]);
  const { payment } = await sales.payments.confirmCash(order.id, 329, "exact");
  assert.equal(payment.changeMinor, 0);
  assert.equal(payment.amountReceivedMinor, 329);
});

test("an order can be paid only once", async () => {
  const sales = salesFixture();
  const order = await sales.order([[BREAD, 1]]);
  await sales.payments.confirmCash(order.id, 500, "cash-1");
  await assert.rejects(sales.payments.confirmCash(order.id, 500, "cash-2"), OrderNotPayableError);
  await assert.rejects(sales.payments.beginCard(order.id, "card-after-cash"), OrderNotPayableError);
  assert.equal((await sales.paymentRepository.findByOrderId(order.id)).length, 1);
  assert.equal((await sales.outboxRepository.list()).length, 1, "only one completed-sale event");
});

test("paying an unknown order fails", async () => {
  const sales = salesFixture();
  await assert.rejects(sales.payments.confirmCash("no-such-order", 100, "cash"), OrderNotFoundError);
  await assert.rejects(sales.payments.beginCard("no-such-order", "card"), OrderNotFoundError);
});

test("a declined card leaves the order unpaid, issues no receipt, and cash can still complete the sale", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 1]]);
  const card = await sales.payments.beginCard(order.id, "card-1");
  const declined = await sales.payments.applyCardOutcome(card.id, "failed");
  assert.equal(declined.status, "failed");
  assert.equal((await sales.checkout.get(order.id))?.status, "pending_payment");
  await assert.rejects(sales.receipts.getByOrderId(order.id), SaleNotCompletedError);
  assert.equal((await sales.outboxRepository.list()).length, 0, "no completed-sale event for a declined card");

  await assert.rejects(sales.payments.applyCardOutcome(card.id, "succeeded"), PaymentAlreadyFinalError, "a declined payment cannot later succeed");

  const { receipt } = await sales.payments.confirmCash(order.id, 700, "cash-after-decline");
  assert.equal(receipt.paymentMethod, "cash");
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
});

test("a card approved straight away completes the sale with a card receipt", async () => {
  const sales = salesFixture({ cardResult: "succeeded" });
  const order = await sales.order([[WATER, 3]]);
  const payment = await sales.payments.beginCard(order.id, "card-ok");
  assert.equal(payment.status, "succeeded");
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
  const receipt = await sales.receipts.getByOrderId(order.id);
  assert.equal(receipt.paymentMethod, "card");
  assert.equal(receipt.totalMinor, 357);
});

test("a repeated card approval is harmless and the event is not duplicated", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 1]]);
  const card = await sales.payments.beginCard(order.id, "card-1");
  await sales.payments.applyCardOutcome(card.id, "succeeded");
  await sales.payments.applyCardOutcome(card.id, "succeeded");
  assert.equal((await sales.outboxRepository.list()).length, 1);
  assert.equal(await sales.payments.beginCard(order.id, "card-1").then((again) => again.id), card.id, "same key returns the same payment");
});

// ---------------------------------------------------------------- Sales → Inventory

async function connectedStore(stock: Record<string, number>) {
  const inventoryRepository = new InMemoryInventoryRepository();
  const at = NOW.toISOString();
  for (const product of sampleProducts) {
    await inventoryRepository.createProduct({
      id: product.productId,
      name: product.name,
      ean: product.ean,
      active: product.active,
      pricing: calculatePricing(Math.floor(product.unitPriceMinor / 2), product.unitPriceMinor, product.currency, at),
      stockQuantity: stock[product.productId] ?? 0,
      reorderLevel: null,
      locationIds: [],
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
  }
  const inventory = new DefaultInventoryService(inventoryRepository, () => new Date(NOW));
  const consumer = new SaleCompletedConsumer(inventoryRepository);
  const published: SaleCompletedEvent[] = [];
  const sales = salesFixture({ inventory: { async publish(event) { published.push(event); await consumer.consume(event); } } });
  const stockOf = async (productId: string) => (await inventory.getProduct(productId)).stockQuantity;
  return { sales, inventory, published, stockOf };
}

test("a completed sale deducts the sold quantities from Inventory", async () => {
  const { sales, stockOf, published } = await connectedStore({ "product-1": 10, "product-2": 5 });
  const order = await sales.order([[COFFEE, 3], [BREAD, 1]]);
  assert.equal(await stockOf("product-1"), 10, "checkout alone does not touch stock");
  await sales.payments.confirmCash(order.id, 5000, "cash");
  assert.equal(await stockOf("product-1"), 7);
  assert.equal(await stockOf("product-2"), 4);
  assert.equal(published.length, 1);
  assert.deepEqual(published[0]?.items, [{ productId: "product-1", quantity: 3 }, { productId: "product-2", quantity: 1 }]);
  assert.equal(published[0]?.saleId, order.id);
});

test("retrying a payment re-sends the same event and Inventory deducts it only once", async () => {
  const { sales, stockOf, published } = await connectedStore({ "product-1": 10 });
  const order = await sales.order([[COFFEE, 2]]);
  await sales.payments.confirmCash(order.id, 1500, "cash");
  await sales.payments.confirmCash(order.id, 1500, "cash");
  await sales.payments.confirmCash(order.id, 1500, "cash");
  assert.equal(published.length, 3);
  assert.equal(new Set(published.map((event) => event.eventId)).size, 1, "every retry carries the same event ID");
  assert.equal(await stockOf("product-1"), 8);
});

test("separate sales of the same product add up", async () => {
  const { sales, stockOf } = await connectedStore({ "product-3": 10 });
  for (const [index, quantity] of [3, 4, 1].entries()) {
    const order = await sales.order([[WATER, quantity]], `checkout-${index}`);
    await sales.payments.confirmCash(order.id, 1000, `cash-${index}`);
  }
  assert.equal(await stockOf("product-3"), 2);
});

test("a sale that leaves a product at or below its reorder level puts it on the reorder list", async () => {
  const { sales, inventory } = await connectedStore({ "product-2": 6 });
  await inventory.setReorderLevel("product-2", 3);
  assert.equal((await inventory.listReorderItems()).length, 0);
  const order = await sales.order([[BREAD, 3]]);
  await sales.payments.confirmCash(order.id, 1000, "cash");
  assert.deepEqual((await inventory.listReorderItems()).map((item) => item.product.id), ["product-2"]);
});

test("Inventory refuses a stock decrease it cannot cover and deducts nothing", async () => {
  const { sales, stockOf } = await connectedStore({ "product-1": 5, "product-2": 1 });
  const order = await sales.order([[COFFEE, 2], [BREAD, 2]]);
  await sales.payments.confirmCash(order.id, 5000, "cash").catch(() => undefined);
  assert.equal(await stockOf("product-1"), 5, "the coffee line is not applied on its own");
  assert.equal(await stockOf("product-2"), 1);
});

// Part 1 design, section 3.3: if Inventory is unavailable, checkout continues. Sales records the
// sale and the stock decrease is queued (transactional outbox) and applied when Inventory returns.

test("a sale made while Inventory is down stays in the Sales outbox and is applied once when Inventory returns", async () => {
  const at = NOW.toISOString();
  const inventoryRepository = new InMemoryInventoryRepository();
  await inventoryRepository.createProduct({
    id: "product-1", name: "Coffee", ean: COFFEE, active: true,
    pricing: calculatePricing(300, 649, "EUR", at), stockQuantity: 10, reorderLevel: null, locationIds: [], createdAt: at, updatedAt: at, version: 1,
  });
  const consumer = new SaleCompletedConsumer(inventoryRepository);
  let inventoryUp = false;
  const sales = salesFixture({ inventory: { async publish(event) {
    if (!inventoryUp) throw new Error("Inventory database unavailable");
    await consumer.consume(event);
  } } });

  const order = await sales.order([[COFFEE, 2]]);
  await sales.payments.confirmCash(order.id, 2000, "cash").catch(() => undefined);
  assert.equal((await sales.checkout.get(order.id))?.status, "completed", "the sale is recorded in Sales");
  assert.equal((await sales.receipts.getByOrderId(order.id)).totalMinor, 1298, "the customer gets a receipt");
  const queued = await sales.outboxRepository.list();
  assert.equal(queued.length, 1, "the stock decrease is queued");
  assert.equal((await inventoryRepository.findProductById("product-1"))?.stockQuantity, 10);

  // Inventory comes back; the queued event is sent, then sent again by a second retry.
  inventoryUp = true;
  for (const event of [...queued, ...queued]) await consumer.consume(event);
  assert.equal((await inventoryRepository.findProductById("product-1"))?.stockQuantity, 8, "applied exactly once");
});

test("the cashier's payment succeeds even when Inventory is down", async () => {
  const sales = salesFixture({ inventory: { async publish() { throw new Error("Inventory database unavailable"); } } });
  const order = await sales.order([[COFFEE, 1]]);
  const { receipt } = await sales.payments.confirmCash(order.id, 1000, "cash");
  assert.equal(receipt.totalMinor, 649);
});

// ---------------------------------------------------------------- critical-issue regressions

test("concurrent cash payments with different keys take the money once", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 1]]);
  const results = await Promise.allSettled([sales.payments.confirmCash(order.id, 1000, "a"), sales.payments.confirmCash(order.id, 2000, "b")]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((await sales.paymentRepository.findByOrderId(order.id)).length, 1);
});

test("while a card payment is open, cash and a second card are refused", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 1]]);
  const card = await sales.payments.beginCard(order.id, "card-1");
  await assert.rejects(sales.payments.confirmCash(order.id, 1000, "cash"), PaymentInProgressError);
  await assert.rejects(sales.payments.beginCard(order.id, "card-2"), PaymentInProgressError);
  await sales.payments.applyCardOutcome(card.id, "succeeded");
  assert.equal((await sales.paymentRepository.findByOrderId(order.id)).length, 1);
});

test("concurrent approve and decline leave payment and order consistent", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 1]]);
  const card = await sales.payments.beginCard(order.id, "card-1");
  await Promise.allSettled([sales.payments.applyCardOutcome(card.id, "succeeded"), sales.payments.applyCardOutcome(card.id, "failed")]);
  assert.equal((await sales.paymentRepository.findById(card.id))?.status, "succeeded");
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
});

test("a card attempt survives a failed provider call and resumes with the same key", async () => {
  let calls = 0;
  const sales = createSalesModule({ cardPaymentProvider: { async initiate() {
    if (++calls === 1) throw new Error("terminal timeout");
    return { providerReference: "ref", status: "succeeded" as const };
  } } });
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const order = await sales.checkout.checkout({ cartId: cart.id, customerId: "c", employeeId: "4", idempotencyKey: "o" });
  await assert.rejects(sales.payments.beginCard(order.id, "card"), /terminal timeout/);
  assert.equal((await sales.payments.beginCard(order.id, "card")).status, "succeeded");
  assert.equal((await sales.paymentRepository.findByOrderId(order.id)).length, 1);
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
});

test("the outbox dispatcher keeps retrying a sale until Inventory accepts it", async () => {
  let up = false;
  const applied: string[] = [];
  const inventory = { async publish(event: SaleCompletedEvent) { if (!up) throw new Error("down"); applied.push(event.eventId); } };
  const sales = salesFixture({ inventory });
  const order = await sales.order([[COFFEE, 1]]);
  await sales.payments.confirmCash(order.id, 1000, "cash");
  let time = Date.now();
  const dispatcher = new SalesOutboxDispatcher(sales.outboxRepository, inventory, { now: () => new Date(time) });
  assert.equal((await dispatcher.dispatchBatch()).failed.length, 1);
  up = true;
  assert.equal((await dispatcher.dispatchBatch()).delivered, 0, "waits before retrying");
  time += 5_000;
  assert.equal((await dispatcher.dispatchBatch()).delivered, 1);
  time += 3_600_000;
  assert.equal((await dispatcher.dispatchBatch()).delivered, 0, "a delivered sale is not sent again");
  assert.deepEqual(applied, [`sale-completed-${order.id}`]);
});

/** Two tills sharing one real in-memory Inventory with the given coffee stock. */
async function reservationFixture(coffeeStock: number) {
  const inventory = new InMemoryInventoryRepository();
  const at = NOW.toISOString();
  await inventory.createProduct({
    id: "product-1", name: "Coffee", ean: COFFEE, active: true, pricing: calculatePricing(100, 649, "EUR", at),
    stockQuantity: coffeeStock, reorderLevel: 0, locationIds: [], createdAt: at, updatedAt: at, version: 1,
  });
  const consumer = new SaleCompletedConsumer(inventory);
  let time = NOW.getTime();
  let up = true;
  const publisher = {
    async publish(event: SaleCompletedEvent) {
      if (!up) throw new Error("Inventory database unavailable");
      await consumer.consume(event);
    },
  };
  const sales = createSalesModule({
    clock: { now: () => new Date(time) },
    inventorySalesPort: publisher,
    stockReservations: {
      async reserve(saleId, items) {
        if (!up) throw new Error("Inventory database unavailable");
        return inventory.reserveStock({ saleId, items, now: new Date(time).toISOString(), expiresAt: new Date(time + 60_000).toISOString() });
      },
      release: (saleId) => inventory.releaseStock(saleId),
    },
  });
  return {
    ...sales,
    held: () => inventory.heldQuantity("product-1", new Date(time).toISOString()),
    adjustStock: (delta: number) => new DefaultInventoryService(inventory).adjustStock({
      productId: "product-1", delta, reason: "correction", employeeId: "4", idempotencyKey: `adjust-${time}-${delta}`,
    }),
    stock: async () => (await inventory.findProductById("product-1"))!.stockQuantity,
    advanceTime(milliseconds: number) { time += milliseconds; },
    setInventoryUp(value: boolean) { up = value; },
    dispatcher: () => new SalesOutboxDispatcher(sales.outboxRepository, publisher, { now: () => new Date(time) }),
    async cart(quantity: number) {
      const cart = await sales.carts.create();
      await sales.carts.addItem(cart.id, COFFEE, quantity);
      return { cartId: cart.id, customerId: "c", employeeId: "4", idempotencyKey: cart.id };
    },
  };
}

test("two tills cannot both check out the last item; the loser keeps an open cart", async () => {
  const sales = await reservationFixture(1);
  const requests = [await sales.cart(1), await sales.cart(1)];
  const results = await Promise.allSettled(requests.map((request) => sales.checkout.checkout(request)));
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const loser = results.findIndex((result) => result.status === "rejected");
  assert.ok((results[loser] as PromiseRejectedResult).reason instanceof InsufficientStockError);
  assert.equal((await sales.carts.get(requests[loser]!.cartId)).status, "open");
  assert.equal(await sales.stock(), 1, "a reservation does not change the physical stock");
});

test("a paid order uses up its own reservation", async () => {
  const sales = await reservationFixture(3);
  const order = await sales.checkout.checkout(await sales.cart(2));
  await sales.payments.confirmCash(order.id, 5000, "cash");
  assert.equal(await sales.stock(), 1);
  await sales.checkout.checkout(await sales.cart(1));
  await assert.rejects(async () => sales.checkout.checkout(await sales.cart(1)), InsufficientStockError);
});

test("an expired reservation frees the stock, and the late order cannot be paid for it", async () => {
  const sales = await reservationFixture(1);
  const late = await sales.checkout.checkout(await sales.cart(1));
  sales.advanceTime(60_000);
  const second = await sales.checkout.checkout(await sales.cart(1));
  await assert.rejects(sales.payments.confirmCash(late.id, 5000, "late"), InsufficientStockError);
  await assert.rejects(sales.payments.beginCard(late.id, "late-card"), InsufficientStockError);
  assert.equal((await sales.paymentRepository.findByOrderId(late.id)).length, 0);
  await sales.payments.confirmCash(second.id, 5000, "second");
  assert.equal(await sales.stock(), 0);
});

test("an expired order can still be paid while the stock is there, and its retry replays", async () => {
  const sales = await reservationFixture(1);
  const order = await sales.checkout.checkout(await sales.cart(1));
  sales.advanceTime(60_000);
  const paid = await sales.payments.confirmCash(order.id, 5000, "cash");
  assert.deepEqual(await sales.payments.confirmCash(order.id, 5000, "cash"), paid);
  assert.equal(await sales.stock(), 0);
});

test("a failed order save releases the reservation", async () => {
  const sales = await reservationFixture(1);
  const create = sales.orderRepository.create.bind(sales.orderRepository);
  sales.orderRepository.create = async () => { throw new Error("Sales database unavailable"); };
  const request = await sales.cart(1);
  await assert.rejects(sales.checkout.checkout(request), /Sales database unavailable/);
  sales.orderRepository.create = create;
  await sales.checkout.checkout(await sales.cart(1));
});

test("checkout and payment continue without a reservation when Inventory is down", async () => {
  const sales = await reservationFixture(1);
  sales.setInventoryUp(false);
  const order = await sales.checkout.checkout(await sales.cart(1));
  assert.equal((await sales.payments.confirmCash(order.id, 5000, "cash")).payment.status, "succeeded");
});

test("a paid sale keeps its stock until Inventory has deducted it, even after its hold expired", async () => {
  const sales = await reservationFixture(1);
  const paid = await sales.checkout.checkout(await sales.cart(1));
  sales.setInventoryUp(false);
  await sales.payments.confirmCash(paid.id, 5000, "cash");
  sales.advanceTime(3 * 60 * 60_000);
  sales.setInventoryUp(true);
  await assert.rejects(async () => sales.checkout.checkout(await sales.cart(1)), InsufficientStockError);
  assert.equal((await sales.dispatcher().dispatchBatch()).delivered, 1);
  assert.equal(await sales.stock(), 0);
});

test("an order keeps its stock while its card payment is in progress, however long that takes", async () => {
  const sales = await reservationFixture(1);
  const order = await sales.checkout.checkout(await sales.cart(1));
  const payment = await sales.payments.beginCard(order.id, "card");
  for (const status of ["pending", "processing"] as const) {
    if (status === "processing") await sales.payments.applyCardOutcome(payment.id, status);
    sales.advanceTime(3 * 60 * 60_000);
    await assert.rejects(async () => sales.checkout.checkout(await sales.cart(1)), InsufficientStockError, status);
  }
  await sales.payments.applyCardOutcome(payment.id, "succeeded");
  assert.equal(await sales.stock(), 0);
  assert.equal(await sales.held(), 0);
});

test("a card payment approved while a hold is being renewed does not lose its stock", async () => {
  const sales = await reservationFixture(1);
  const order = await sales.checkout.checkout(await sales.cart(1));
  const payment = await sales.payments.beginCard(order.id, "card");
  sales.advanceTime(3 * 60 * 60_000);
  const request = await sales.cart(1);
  const list = sales.outboxRepository.listUndelivered.bind(sales.outboxRepository);
  sales.outboxRepository.listUndelivered = async (limit) => {
    const events = await list(limit);
    // Approved right after this read, with Inventory unable to deduct it yet.
    sales.setInventoryUp(false);
    await sales.payments.applyCardOutcome(payment.id, "succeeded");
    sales.setInventoryUp(true);
    return events;
  };
  await assert.rejects(sales.checkout.checkout(request), InsufficientStockError);
});

for (const outcome of ["failed", "cancelled"] as const) {
  test(`a ${outcome} card payment lets the hold run out`, async () => {
    const sales = await reservationFixture(1);
    const order = await sales.checkout.checkout(await sales.cart(1));
    await sales.payments.applyCardOutcome((await sales.payments.beginCard(order.id, "card")).id, outcome);
    await assert.rejects(async () => sales.checkout.checkout(await sales.cart(1)), InsufficientStockError);
    sales.advanceTime(60_000);
    await sales.checkout.checkout(await sales.cart(1));
  });
}

test("a stock correction is not blocked by holds, and the held quantity stays visible", async () => {
  const sales = await reservationFixture(3);
  await sales.checkout.checkout(await sales.cart(2));
  assert.equal(await sales.held(), 2);
  assert.equal((await sales.adjustStock(-2)).adjustment.quantityAfter, 1);
  assert.equal(await sales.held(), 2);
  sales.advanceTime(60_000);
  assert.equal(await sales.held(), 0, "an expired hold does not count");
});

test("undelivered sales are retried at least once a minute", async () => {
  const sales = await reservationFixture(1);
  const order = await sales.checkout.checkout(await sales.cart(1));
  sales.setInventoryUp(false);
  await sales.payments.confirmCash(order.id, 5000, "cash");
  for (let attempt = 0; attempt < 12; attempt += 1) {
    assert.equal((await sales.dispatcher().dispatchBatch()).failed.length, 1);
    sales.advanceTime(60_000);
  }
});

test("a card attempt the provider never confirmed can be cancelled and paid in cash", async () => {
  const calls: Array<{ resolve(value: { providerReference: string; status: "pending" }): void; reject(error: Error): void }> = [];
  const sales = createSalesModule({ cardPaymentProvider: { initiate: () => new Promise((resolve, reject) => { calls.push({ resolve, reject }); }) } });
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const order = await sales.checkout.checkout({ cartId: cart.id, customerId: "c", employeeId: "4", idempotencyKey: "o" });
  assert.equal(await sales.payments.cancelUnconfirmedCard(order.id), null, "nothing to cancel yet");

  const start = sales.payments.beginCard(order.id, "card-1");
  const doubleClick = sales.payments.beginCard(order.id, "card-1");
  while (!calls.length) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(sales.payments.cancelUnconfirmedCard(order.id), PaymentInProgressError, "the provider may still charge the card");
  calls[0]!.reject(new Error("terminal timeout"));
  await assert.rejects(start, /terminal timeout/);
  await assert.rejects(doubleClick, /terminal timeout/);
  assert.equal(calls.length, 1, "a repeated click does not start a second charge");

  assert.equal((await sales.payments.cancelUnconfirmedCard(order.id))?.status, "cancelled");
  assert.equal((await sales.payments.confirmCash(order.id, 1000, "cash")).payment.status, "succeeded");
  await assert.rejects(sales.payments.cancelUnconfirmedCard(order.id), PaymentAlreadyFinalError);
});

test("a card payment the provider confirmed cannot be given up", async () => {
  const sales = salesFixture();
  const order = await sales.order([[COFFEE, 1]]);
  await sales.payments.beginCard(order.id, "card-1");
  await assert.rejects(sales.payments.cancelUnconfirmedCard(order.id), PaymentInProgressError);
});

test("waiting for a stalled dependency ends at the time limit", async () => {
  await assert.rejects(withTimeLimit(new Promise(() => undefined), 20, "too slow"), DependencyUnavailableError);
  assert.equal(await withTimeLimit(Promise.resolve("answer"), 20, "too slow"), "answer");
});
