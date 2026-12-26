/**
 * Sales PostgreSQL tests for payment atomicity and the outbox. Opt-in: they need a disposable
 * database initialized with postgres/init/sales/01-schema.sql, and they EMPTY the Sales
 * transaction tables before each test. See backend/tests/README.md.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { SalesOutboxDispatcher } from "../../src/modules/sales/application/sales-outbox.dispatcher.js";
import { createSalesModule } from "../../src/modules/sales/composition.js";
import { OrderNotFoundError, PaymentNotFoundError } from "../../src/modules/sales/domain/errors.js";
import type { SaleCompletedEvent } from "../../src/modules/sales/domain/models.js";
import { MemoryProductCatalogRepository } from "../../src/modules/sales/infrastructure/memory/memory-repositories.js";
import {
  PostgresOrderRepository, PostgresOutboxRepository, PostgresPaymentRepository, PostgresReceiptRepository, PostgresSaleTransaction,
} from "../../src/modules/sales/infrastructure/postgres/index.js";
import { PostgresDatabase } from "../../src/shared/database/postgres.js";

const url = process.env.SALES_TEST_DATABASE_URL;
const skip = url ? false : "set SALES_TEST_DATABASE_URL to run PostgreSQL tests";
const EAN = "4006381333931";
let db: PostgresDatabase;

before(() => { if (url) db = new PostgresDatabase({ connectionString: url }, "sales-postgres-test"); });
beforeEach(async () => {
  if (url) await db.query("TRUNCATE app.salesoutbox, app.receipt, app.payment, app.orderitem, app.customerorder");
});
after(async () => { if (url) await db.close(); });

function module(publish: (event: SaleCompletedEvent) => Promise<void> = async () => undefined) {
  return createSalesModule({
    productCatalog: new MemoryProductCatalogRepository([{ productId: "1", ean: EAN, name: "Coffee", unitPriceMinor: 649, currency: "EUR", active: true }]),
    orderRepository: new PostgresOrderRepository(db),
    paymentRepository: new PostgresPaymentRepository(db),
    receiptRepository: new PostgresReceiptRepository(db),
    outboxRepository: new PostgresOutboxRepository(db),
    saleTransaction: new PostgresSaleTransaction(db),
    inventorySalesPort: { publish },
  });
}

async function createOrder(sales: ReturnType<typeof module>) {
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, EAN, 1);
  return sales.checkout.checkout({ cartId: cart.id, customerId: "walk-in", employeeId: "4", idempotencyKey: cart.id });
}

const count = async (table: string) => Number((await db.query(`SELECT count(*) AS n FROM app.${table}`)).rows[0]!.n);

test("concurrent payments of one order succeed once; same-key requests replay", { skip }, async () => {
  const sales = module();
  const order = await createOrder(sales);
  const mixed = await Promise.allSettled([
    ...Array.from({ length: 5 }, (_, index) => sales.payments.confirmCash(order.id, 1000 + index, `cash-${index}`)),
    ...Array.from({ length: 3 }, () => sales.payments.confirmCash(order.id, 1000, "cash-0")),
  ]);
  const paid = mixed.flatMap((result) => (result.status === "fulfilled" ? [result.value.payment.id] : []));
  assert.ok(paid.length >= 1);
  assert.equal(new Set(paid).size, 1);
  assert.deepEqual([await count("payment"), await count("receipt"), await count("salesoutbox")], [1, 1, 1]);
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
});

test("the schema refuses a second successful payment", { skip }, async () => {
  const sales = module();
  const order = await createOrder(sales);
  const { payment } = await sales.payments.confirmCash(order.id, 1000, "cash");
  await assert.rejects(sales.paymentRepository.create({ ...payment, id: crypto.randomUUID(), idempotencyKey: "other" }), /payment_one_success_per_order_uq/);
});

test("a failure while completing the sale rolls the payment back, and the retry succeeds", { skip }, async () => {
  const sales = module();
  const order = await createOrder(sales);
  await db.query("ALTER TABLE app.salesoutbox ADD CONSTRAINT test_block CHECK (false) NOT VALID");
  try {
    await assert.rejects(sales.payments.confirmCash(order.id, 1000, "cash"), /test_block/);
  } finally {
    await db.query("ALTER TABLE app.salesoutbox DROP CONSTRAINT test_block");
  }
  assert.deepEqual([await count("payment"), await count("receipt")], [0, 0]);
  assert.equal((await sales.checkout.get(order.id))?.status, "pending_payment");
  await sales.payments.confirmCash(order.id, 1000, "cash");
  assert.equal((await sales.checkout.get(order.id))?.status, "completed");
});

test("the stored event is redelivered unchanged, once, across two workers", { skip }, async () => {
  const sent: string[] = [];
  let up = false;
  const publish = async (event: SaleCompletedEvent) => { sent.push(JSON.stringify(event)); if (!up) throw new Error("down"); };
  const sales = module(publish);
  await sales.payments.confirmCash((await createOrder(sales)).id, 1000, "cash");
  const outbox = new PostgresOutboxRepository(db);
  assert.deepEqual((await outbox.listUndelivered(10)).map((event) => JSON.stringify(event)), sent);
  up = true;
  const dispatcher = new SalesOutboxDispatcher(new PostgresOutboxRepository(db), { publish }, { now: () => new Date(Date.now() + 1_000) });
  const results = await Promise.all([dispatcher.dispatchBatch(), dispatcher.dispatchBatch()]);
  assert.equal(results[0].delivered + results[1].delivered, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1], sent[0], "Inventory fingerprints the serialized event");
  assert.deepEqual(await outbox.listUndelivered(10), []);
  assert.equal((await db.query("SELECT status FROM app.salesoutbox")).rows[0]!.status, "delivered");
});

test("cancelling and paying an order at the same time: exactly one wins", { skip }, async () => {
  const sales = module();
  for (let round = 0; round < 10; round += 1) {
    const order = await createOrder(sales);
    const [paid, cancelled] = await Promise.allSettled([
      sales.payments.confirmCash(order.id, 1000, `race-${round}`),
      sales.cancellation.cancel(order.id),
    ]);
    assert.notEqual(paid.status, cancelled.status);
    assert.equal((await sales.checkout.get(order.id))?.status, paid.status === "fulfilled" ? "completed" : "cancelled");
  }
});

test("expiry cancels only old unpaid orders without a card payment in progress", { skip }, async () => {
  const sales = module();
  const [old, withCard, recent] = [await createOrder(sales), await createOrder(sales), await createOrder(sales)];
  await sales.payments.beginCard(withCard.id, "card");
  await db.query("UPDATE app.customerorder SET createdat = now() - interval '25 hours' WHERE id = ANY($1::uuid[])", [[old.id, withCard.id]]);
  assert.equal(await sales.cancellation.expireUnpaid(), 1);
  const statuses = await Promise.all([old, withCard, recent].map(async (order) => (await sales.checkout.get(order.id))?.status));
  assert.deepEqual(statuses, ["cancelled", "pending_payment", "pending_payment"]);
});

test("orders awaiting a card payment are found by product until the payment ends", { skip }, async () => {
  const sales = module();
  const [older, newer] = [await createOrder(sales), await createOrder(sales)];
  await createOrder(sales);
  const payments = [await sales.payments.beginCard(newer.id, "newer"), await sales.payments.beginCard(older.id, "older")];
  const find = (productId: string, limit = 10) => sales.orderRepository.findAwaitingCard([productId, "999"], limit);
  await db.query("UPDATE app.customerorder SET createdat = now() - interval '1 hour' WHERE id = $1", [older.id]);
  // A second line: every line of the order is held, not only the product asked for.
  await db.query(`INSERT INTO app.orderitem (id, orderid, productid, productean, productname, quantity, unitpriceminor, linetotalminor, currency)
    VALUES (gen_random_uuid(), $1, 2, '5901234123457', 'Bread', 3, 100, 300, 'EUR')`, [older.id]);
  const [first, second] = await find("1");
  assert.equal(first?.orderId, older.id);
  assert.deepEqual([...first!.items].sort((left, right) => left.quantity - right.quantity), [{ productId: "1", quantity: 1 }, { productId: "2", quantity: 3 }]);
  assert.deepEqual(second, { orderId: newer.id, items: [{ productId: "1", quantity: 1 }] });
  assert.equal((await find("1", 1)).length, 1);
  assert.deepEqual((await find("2")).map(({ orderId }) => orderId), [older.id]);
  assert.deepEqual(await find("3"), []);
  await sales.payments.applyCardOutcome(payments[0]!.id, "failed");
  await sales.payments.applyCardOutcome(payments[1]!.id, "succeeded");
  assert.deepEqual(await find("1"), []);
});

test("IDs that are not UUIDs are reported as not found", { skip }, async () => {
  const sales = module();
  assert.equal(await sales.checkout.get("not-a-uuid"), null);
  assert.equal(await sales.receiptRepository.findByOrderId("not-a-uuid"), null);
  await assert.rejects(sales.payments.confirmCash("not-a-uuid", 1000, "cash"), OrderNotFoundError);
  await assert.rejects(sales.payments.applyCardOutcome("not-a-uuid", "succeeded"), PaymentNotFoundError);
  await assert.rejects(sales.cancellation.cancel("not-a-uuid"), OrderNotFoundError);
});

test("a known customer number links the order to the customer; other references stay unlinked", { skip }, async () => {
  const sales = module();
  const customer = String((await db.query("INSERT INTO app.customer (name) VALUES ('Test customer') RETURNING id")).rows[0]!.id);
  const linked = async (customerId: string) => {
    const cart = await sales.carts.create();
    await sales.carts.addItem(cart.id, EAN, 1);
    const order = await sales.checkout.checkout({ cartId: cart.id, customerId, employeeId: "4", idempotencyKey: cart.id });
    const row = (await db.query("SELECT customerrecordid FROM app.customerorder WHERE id = $1", [order.id])).rows[0]!;
    return row.customerrecordid === null ? null : String(row.customerrecordid);
  };
  assert.equal(await linked(customer), customer);
  assert.equal(await linked("walk-in"), null);
  assert.equal(await linked("999999999"), null);
});

test("receipts stored without product IDs get them from the order lines", { skip }, async () => {
  const sales = module();
  const order = await createOrder(sales);
  await sales.payments.confirmCash(order.id, 1000, "cash");
  await db.query("UPDATE app.receipt SET snapshot = jsonb_set(snapshot, '{items,0}', (snapshot #> '{items,0}') - 'productId')");
  const [receipt] = await sales.receipts.list();
  assert.equal(receipt?.items[0]?.productId, "1");
});

test("simultaneous checkouts with the same key all get the same order", { skip }, async () => {
  const sales = module();
  for (let round = 0; round < 10; round += 1) {
    const cart = await sales.carts.create();
    await sales.carts.addItem(cart.id, EAN, 1);
    const request = { cartId: cart.id, customerId: "walk-in", employeeId: "4", idempotencyKey: cart.id };
    const orders = await Promise.all(Array.from({ length: 6 }, () => sales.checkout.checkout(request)));
    assert.equal(new Set(orders.map((order) => order.id)).size, 1);
  }
  assert.equal(await count("customerorder"), 10);
});
