import assert from "node:assert/strict";
import test from "node:test";
import { createSalesModule } from "../src/modules/sales/composition.js";
import { CartNotEditableError } from "../src/modules/sales/domain/errors.js";
import { sampleProducts } from "../src/modules/sales/infrastructure/memory/fixtures.js";
import { MemoryOrderRepository, MemoryProductCatalogRepository } from "../src/modules/sales/infrastructure/memory/memory-repositories.js";

const COFFEE = "4006381333931";
const BREAD = "5901234123457";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Product lookups take a moment, as with PostgreSQL, so overlapping requests really overlap. */
class SlowCatalog extends MemoryProductCatalogRepository {
  override async findByEan(ean: string) {
    await pause(5);
    return super.findByEan(ean);
  }
}

const fixture = () => createSalesModule({ productCatalog: new SlowCatalog(sampleProducts) });
const request = (cartId: string, idempotencyKey: string) => ({ cartId, customerId: "c", employeeId: "4", idempotencyKey });

test("simultaneous scans all end up in the cart", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await Promise.all([COFFEE, BREAD, COFFEE, COFFEE].map((ean) => sales.carts.addItem(cart.id, ean, 1)));
  const items = (await sales.carts.get(cart.id)).items;
  assert.deepEqual(items.map(({ ean, quantity }) => [ean, quantity]), [[COFFEE, 3], [BREAD, 1]]);
});

test("simultaneous checkouts create one order", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const results = await Promise.allSettled(["a", "b", "c"].map((key) => sales.checkout.checkout(request(cart.id, key))));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  for (const result of results) if (result.status === "rejected") assert.ok(result.reason instanceof CartNotEditableError);
});

test("simultaneous checkouts with the same key return the same order", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const [first, second] = await Promise.all([1, 2].map(() => sales.checkout.checkout(request(cart.id, "same"))));
  assert.equal(first!.id, second!.id);
});

test("an edit during checkout cannot reopen the cart", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const checkout = sales.checkout.checkout(request(cart.id, "checkout"));
  await assert.rejects(sales.carts.addItem(cart.id, BREAD, 1), CartNotEditableError);
  assert.equal((await checkout).items.length, 1);
  assert.equal((await sales.cartRepository.findById(cart.id))?.status, "checked_out");
});

test("a price refresh does not lose an item scanned at the same time", async () => {
  const sales = fixture();
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  await Promise.all([sales.carts.refreshPrices(cart.id), sales.carts.addItem(cart.id, BREAD, 1)]);
  assert.deepEqual((await sales.carts.get(cart.id)).items.map(({ ean }) => ean), [COFFEE, BREAD]);
});

test("checkout returns the order when it was saved but the confirmation was lost", async () => {
  const orders = new MemoryOrderRepository();
  const create = orders.create.bind(orders);
  orders.create = async (order) => { await create(order); throw new Error("confirmation lost"); };
  const sales = createSalesModule({ orderRepository: orders });
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  assert.equal((await sales.checkout.checkout(request(cart.id, "lost"))).status, "pending_payment");
});
