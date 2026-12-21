/**
 * Inventory's rules for applying a completed sale to stock: all-or-nothing,
 * summed duplicate lines, rejected malformed events, and an audit trail.
 * In-memory only; the same rules are checked against PostgreSQL in
 * postgres/inventory-postgres.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DefaultInventoryService } from "../src/modules/inventory/application/inventory.service.js";
import { SaleCompletedConsumer } from "../src/modules/inventory/application/sale-completed.consumer.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/infrastructure/memory/inventory.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../src/shared/errors/app-error.js";

const NOW = new Date("2026-04-05T12:00:00.000Z");

async function store(stock: Record<string, number>) {
  let nextId = 0;
  const repository = new InMemoryInventoryRepository();
  const service = new DefaultInventoryService(repository, () => new Date(NOW), () => `id-${++nextId}`);
  const consumer = new SaleCompletedConsumer(repository);
  const ids: Record<string, string> = {};
  const eans = ["4006381333931", "5901234123457", "96385074"];
  for (const [index, [name, quantity]] of Object.entries(stock).entries()) {
    const product = await service.createProduct({ name, ean: eans[index]!, buyInPriceMinor: 100, salePriceMinor: 200, currency: "EUR" });
    ids[name] = product.id;
    if (quantity > 0) {
      await service.adjustStock({ productId: product.id, delta: quantity, reason: "manual_adjustment", employeeId: "e1", idempotencyKey: `initial-${name}` });
    }
  }
  const stockOf = async (name: string) => (await service.getProduct(ids[name]!)).stockQuantity;
  const sale = (eventId: string, items: Array<[string, number]>) => ({
    eventId,
    schemaVersion: 1 as const,
    saleId: `sale-${eventId}`,
    occurredAt: NOW.toISOString(),
    items: items.map(([name, quantity]) => ({ productId: ids[name] ?? name, quantity })),
  });
  return { service, consumer, ids, stockOf, sale };
}

test("selling the last units brings stock to exactly zero, and one more is refused", async () => {
  const { consumer, stockOf, sale } = await store({ coffee: 3 });
  await consumer.consume(sale("e1", [["coffee", 3]]));
  assert.equal(await stockOf("coffee"), 0);
  await assert.rejects(consumer.consume(sale("e2", [["coffee", 1]])), ConflictError);
  assert.equal(await stockOf("coffee"), 0, "stock never goes negative");
});

test("a sale is all-or-nothing: one short line cancels every line", async () => {
  const { consumer, stockOf, sale } = await store({ coffee: 10, bread: 1, water: 10 });
  await assert.rejects(consumer.consume(sale("e1", [["coffee", 2], ["bread", 2], ["water", 2]])), ConflictError);
  assert.deepEqual([await stockOf("coffee"), await stockOf("bread"), await stockOf("water")], [10, 1, 10]);
});

test("the same product on two lines is checked against stock as one total", async () => {
  const { consumer, stockOf, sale } = await store({ coffee: 3 });
  await assert.rejects(consumer.consume(sale("too-many", [["coffee", 2], ["coffee", 2]])), ConflictError);
  assert.equal(await stockOf("coffee"), 3);
  const result = await consumer.consume(sale("fits", [["coffee", 1], ["coffee", 2]]));
  assert.equal(await stockOf("coffee"), 0);
  assert.equal(result.movements.length, 1, "one stock movement per product");
  assert.equal(result.movements[0]?.delta, -3);
});

test("a refused sale can be retried with the same event ID after restocking", async () => {
  const { service, consumer, ids, stockOf, sale } = await store({ coffee: 1 });
  const event = sale("retry-me", [["coffee", 2]]);
  await assert.rejects(consumer.consume(event), ConflictError);
  await service.adjustStock({ productId: ids.coffee!, delta: 5, reason: "manual_adjustment", employeeId: "e1", idempotencyKey: "restock" });
  const result = await consumer.consume(event);
  assert.equal(result.replayed, false, "the failed attempt did not use up the event ID");
  assert.equal(await stockOf("coffee"), 4);
});

test("malformed or unsupported sale events are rejected before stock changes", async () => {
  const { consumer, stockOf, sale } = await store({ coffee: 5 });
  const good = sale("e1", [["coffee", 1]]);
  const bad = [
    { ...good, schemaVersion: 2 as unknown as 1 },
    { ...good, eventId: "  " },
    { ...good, saleId: "" },
    { ...good, occurredAt: "yesterday" },
  ];
  for (const event of bad) await assert.rejects(async () => consumer.consume(event), ValidationError, JSON.stringify(event));
  await assert.rejects(consumer.consume({ ...good, eventId: "empty", items: [] }), ValidationError);
  await assert.rejects(consumer.consume(sale("negative", [["coffee", -1]])), ValidationError);
  await assert.rejects(consumer.consume(sale("fraction", [["coffee", 1.5]])), ValidationError);
  await assert.rejects(consumer.consume(sale("unknown", [["no-such-product", 1]])), NotFoundError);
  assert.equal(await stockOf("coffee"), 5);
});

test("every sale leaves a stock movement that points back to the sale", async () => {
  const { service, consumer, ids, sale } = await store({ coffee: 10 });
  await consumer.consume(sale("e1", [["coffee", 4]]));
  const movements = await service.listStockMovements(ids.coffee!);
  const saleMovement = movements.find((movement) => movement.reason === "sale");
  assert.equal(saleMovement?.delta, -4);
  assert.equal(saleMovement?.quantityAfter, 6);
  assert.equal(saleMovement?.referenceId, "sale-e1");
  assert.equal(saleMovement?.eventId, "e1");
});

test("a sale bumps the product version so catalog readers see the change", async () => {
  const { service, consumer, ids, sale } = await store({ coffee: 10 });
  const before = (await service.getProduct(ids.coffee!)).version;
  await consumer.consume(sale("e1", [["coffee", 1]]));
  assert.equal((await service.getProduct(ids.coffee!)).version, before + 1);
});
