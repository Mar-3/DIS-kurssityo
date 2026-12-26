/**
 * Sales PostgreSQL tests for payment atomicity and the outbox. Opt-in: they need a disposable
 * database initialized with postgres/init/sales/01-schema.sql, and they EMPTY the Sales
 * transaction tables before each test. See backend/tests/README.md.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { SalesOutboxDispatcher } from "../../src/modules/sales/application/sales-outbox.dispatcher.js";
import { createSalesModule } from "../../src/modules/sales/composition.js";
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
