/** PostgreSQL cart storage and locking. Opt-in: needs SALES_TEST_DATABASE_URL, and EMPTIES the cart and order tables. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createSalesModule } from "../../src/modules/sales/composition.js";
import { CartNotEditableError, CartNotFoundError } from "../../src/modules/sales/domain/errors.js";
import { sampleProducts } from "../../src/modules/sales/infrastructure/memory/fixtures.js";
import { MemoryProductCatalogRepository } from "../../src/modules/sales/infrastructure/memory/memory-repositories.js";
import { PostgresCartRepository, PostgresOrderRepository } from "../../src/modules/sales/infrastructure/postgres/index.js";
import type { CartLockTimes } from "../../src/modules/sales/infrastructure/postgres/cart.repository.js";
import { PostgresDatabase } from "../../src/shared/database/postgres.js";
import { ConflictError } from "../../src/shared/errors/app-error.js";

const url = process.env.SALES_TEST_DATABASE_URL;
const skip = url ? false : "set SALES_TEST_DATABASE_URL to run PostgreSQL tests";
const COFFEE = "4006381333931";
const BREAD = "5901234123457";
// Order lines need numeric product IDs in PostgreSQL.
const products = sampleProducts.map((product, index) => ({ ...product, productId: String(index + 1) }));
let db: PostgresDatabase;

before(() => { if (url) db = new PostgresDatabase({ connectionString: url }, "cart-repository-test"); });
beforeEach(async () => {
  if (url) await db.query("TRUNCATE app.cart, app.salesoutbox, app.receipt, app.payment, app.orderitem, app.customerorder");
});
after(async () => { if (url) await db.close(); });

/** One API instance. Instances share only the database. */
function instance(times?: CartLockTimes) {
  return createSalesModule({
    productCatalog: new MemoryProductCatalogRepository(products),
    cartRepository: new PostgresCartRepository(db, times),
    orderRepository: new PostgresOrderRepository(db),
  });
}
const request = (cartId: string, idempotencyKey: string) => ({ cartId, customerId: "walk-in", employeeId: "4", idempotencyKey });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a cart survives a restart and can be checked out", { skip }, async () => {
  const before = instance();
  const cart = await before.carts.create("customer-1");
  const filled = await before.carts.addItem(cart.id, COFFEE, 2);
  assert.deepEqual(await instance().carts.get(cart.id), filled);
  const order = await instance().checkout.checkout(request(cart.id, "k"));
  assert.equal(order.totalMinor, filled.totalMinor);
  await assert.rejects(instance().carts.addItem(cart.id, BREAD, 1), CartNotEditableError);
});

test("unknown and malformed cart IDs are not found", { skip }, async () => {
  for (const id of [crypto.randomUUID(), "not-a-uuid"]) {
    await assert.rejects(instance().carts.get(id), CartNotFoundError);
    await assert.rejects(instance().carts.addItem(id, COFFEE, 1), CartNotFoundError);
  }
});

test("scans through different API instances all end up in the cart", { skip }, async () => {
  const instances = [instance(), instance(), instance()];
  const cart = await instances[0]!.carts.create();
  await Promise.all(Array.from({ length: 12 }, (_, index) => instances[index % 3]!.carts.addItem(cart.id, index % 2 ? COFFEE : BREAD, 1)));
  const items = (await instance().carts.get(cart.id)).items;
  assert.deepEqual(Object.fromEntries(items.map((item) => [item.ean, item.quantity])), { [COFFEE]: 6, [BREAD]: 6 });
});

test("simultaneous checkouts through different API instances create one order", { skip }, async () => {
  const cart = await instance().carts.create();
  await instance().carts.addItem(cart.id, COFFEE, 1);
  const results = await Promise.allSettled(["a", "b", "c"].map((key) => instance().checkout.checkout(request(cart.id, key))));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await db.query("SELECT 1 FROM app.customerorder")).rowCount, 1);
});

test("an order closes its cart even if the API stopped before marking the cart", { skip }, async () => {
  const cart = await instance().carts.create();
  await instance().carts.addItem(cart.id, COFFEE, 1);
  await instance().checkout.checkout(request(cart.id, "k"));
  await db.query("UPDATE app.cart SET status = 'open'");
  await assert.rejects(instance().carts.addItem(cart.id, BREAD, 1), CartNotEditableError);
});

test("a busy cart is reported, a lapsed lease is taken over, and its late holder cannot save", { skip }, async () => {
  const times = { leaseMs: 400, waitMs: 100 };
  const slow = new PostgresCartRepository(db, times);
  const other = instance(times);
  const cart = await other.carts.create();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const late = slow.withLock(cart.id, async () => {
    const loaded = (await slow.findById(cart.id))!;
    await finished;
    await slow.save(loaded);
  });
  const lateResult = assert.rejects(late, ConflictError);
  await pause(50);
  await assert.rejects(other.carts.addItem(cart.id, COFFEE, 1), ConflictError);
  await pause(400);
  await other.carts.addItem(cart.id, COFFEE, 1);
  finish();
  await lateResult;
  assert.equal((await other.carts.get(cart.id)).items.length, 1);
});

test("no connection is held while a cart is locked", { skip }, async () => {
  const carts = new PostgresCartRepository(db);
  const cart = await instance().carts.create();
  await carts.withLock(cart.id, async () => { assert.equal(db.pool.idleCount, db.pool.totalCount); });
});
