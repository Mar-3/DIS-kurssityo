/**
 * Inventory PostgreSQL adapter tests. Opt-in: they need a disposable database
 * initialized with postgres/init/inventory/01-schema.sql, and they EMPTY every
 * Inventory table before each test. See backend/tests/README.md.
 *
 *   INVENTORY_TEST_DATABASE_URL=postgresql://un2:pw2@127.0.0.1:55433/db2 npm run test:postgres  (in backend/)
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DefaultInventoryService } from "../../src/modules/inventory/application/inventory.service.js";
import { CatalogOutboxDispatcher } from "../../src/modules/inventory/application/catalog-outbox.dispatcher.js";
import { PostgresInventoryRepository } from "../../src/modules/inventory/infrastructure/postgres/inventory.repository.js";
import { PostgresCatalogOutbox } from "../../src/modules/inventory/infrastructure/postgres/catalog-outbox.js";
import type { CatalogProductChangedEvent } from "../../src/modules/inventory/contracts/events.js";
import { PostgresDatabase } from "../../src/shared/database/postgres.js";
import { ConflictError, NotFoundError, ValidationError } from "../../src/shared/errors/app-error.js";

const url = process.env.INVENTORY_TEST_DATABASE_URL;
const skip = url ? false : "set INVENTORY_TEST_DATABASE_URL to run PostgreSQL tests";
const EMPLOYEE = "3";

let db: PostgresDatabase;
let repository: PostgresInventoryRepository;
let service: DefaultInventoryService;

before(() => {
  if (!url) return;
  db = new PostgresDatabase({ connectionString: url }, "inventory-postgres-test");
  repository = new PostgresInventoryRepository(db);
  service = new DefaultInventoryService(repository);
});

beforeEach(async () => {
  if (!url) return;
  await db.query(`TRUNCATE app.catalogoutbox, app.processedsaleevent, app.stockreservation, app.stockmovement, app.deliveryreceiptitem, app.deliveryreceipt,
    app.supplyorderproduct, app.supplyorder, app.productsupplier, app.supplier, app.productlocation, app.location, app.product RESTART IDENTITY`);
});

after(async () => {
  if (url) await db.close();
});

const createProduct = (ean = "4006381333931", name = "Coffee") =>
  service.createProduct({ name, ean, buyInPriceMinor: 120, salePriceMinor: 250, currency: "EUR" });

const stock = async (productId: string) => (await service.getProduct(productId)).stockQuantity;

test("products persist with database IDs; EAN is unique; catalog outbox row is written with each change", { skip }, async () => {
  const product = await createProduct();
  assert.equal(product.id, "1");
  assert.equal(product.pricing.grossMarginPercent, 52);
  await assert.rejects(createProduct(), ConflictError);
  const updated = await service.updatePricing(product.id, { buyInPriceMinor: 100, salePriceMinor: 300, currency: "EUR" });
  assert.equal(updated.version, 2);
  assert.equal((await service.getProductByEan("4006381333931")).pricing.salePriceMinor, 300);
  await assert.rejects(service.getProduct("not-a-number"), NotFoundError);

  const outbox = await db.query("SELECT productversion, status, payload FROM app.catalogoutbox ORDER BY createdat");
  assert.deepEqual(outbox.rows.map((row) => [Number(row.productversion), row.status]), [[1, "pending"], [2, "pending"]]);
  assert.equal(outbox.rows[1].payload.product.salePriceMinor, 300);
  assert.equal("buyInPriceMinor" in outbox.rows[1].payload.product, false);
});

test("catalog outbox dispatch claims each event once, retries failures, and marks publication", { skip }, async () => {
  await createProduct();
  const published: CatalogProductChangedEvent[] = [];
  let fail = true;
  const outbox = new PostgresCatalogOutbox(db);
  const dispatcher = new CatalogOutboxDispatcher(outbox, {
    async publish(event) {
      if (fail) throw new Error("SalesDown");
      published.push(event);
    },
  });
  assert.deepEqual(await dispatcher.dispatchBatch(), { published: 0, deferred: 1 });
  const pending = await db.query("SELECT status, attempts, lasterrorcode, availableat > now() AS later FROM app.catalogoutbox");
  assert.deepEqual(pending.rows[0], { status: "pending", attempts: 1, lasterrorcode: "Error", later: true });

  await db.query("UPDATE app.catalogoutbox SET availableat = now() - interval '1 second'");
  fail = false;
  const [first, second] = await Promise.all([dispatcher.dispatchBatch(), dispatcher.dispatchBatch()]);
  assert.equal(first.published + second.published, 1, "two workers must not both publish the event");
  assert.equal(published.length, 1);
  assert.equal((await db.query("SELECT status FROM app.catalogoutbox")).rows[0].status, "published");
});

test("stock adjustments are idempotent and never go negative", { skip }, async () => {
  const product = await createProduct();
  const request = { productId: product.id, delta: 5, reason: "manual_adjustment" as const, employeeId: EMPLOYEE, idempotencyKey: "adj-1", note: "count" };
  const first = await service.adjustStock(request);
  const replay = await service.adjustStock(request);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.adjustment.id, first.adjustment.id);
  assert.equal(await stock(product.id), 5);
  await assert.rejects(service.adjustStock({ ...request, delta: 6 }), ConflictError);
  await assert.rejects(service.adjustStock({ ...request, delta: -6, idempotencyKey: "adj-2" }), ValidationError);
  assert.equal(await stock(product.id), 5);
  assert.deepEqual((await service.listStockMovements(product.id)).map((m) => [m.delta, m.quantityAfter, m.reason]), [[5, 5, "manual_adjustment"]]);
});

test("locations, suppliers, supply orders and deliveries update stock and order progress together", { skip }, async () => {
  const product = await createProduct();
  const location = await service.createLocation({ code: "A-01", name: "Aisle 1" });
  await assert.rejects(service.createLocation({ code: "a-01", name: "Duplicate" }), ConflictError);
  await service.assignProductLocation(product.id, location.id);
  assert.deepEqual((await service.listProducts({ locationId: location.id })).map((p) => p.id), [product.id]);

  const supplier = await service.createSupplier({ name: "Roastery", externalReference: "SUP-1" });
  await service.assignProductSupplier(product.id, supplier.id, "R-100");
  await assert.rejects(service.assignProductSupplier(product.id, supplier.id), ConflictError);
  const order = await service.createSupplyOrder({ supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 10 }], createdByEmployeeId: EMPLOYEE });
  await service.submitSupplyOrder(order.id);

  const delivery = { supplyOrderId: order.id, idempotencyKey: "dlv-1", items: [{ ean: product.ean, quantity: 4 }], receivedByEmployeeId: EMPLOYEE };
  const first = await service.receiveDelivery(delivery);
  const replay = await service.receiveDelivery(delivery);
  assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.id, first.receipt.id);
  assert.equal((await service.getSupplyOrder(order.id)).status, "partially_received");
  await assert.rejects(service.receiveDelivery({ ...delivery, idempotencyKey: "dlv-2", items: [{ ean: product.ean, quantity: 7 }] }), ConflictError);
  await service.receiveDelivery({ ...delivery, idempotencyKey: "dlv-3", items: [{ ean: product.ean, quantity: 6 }] });

  const completed = await service.getSupplyOrder(order.id);
  assert.equal(completed.status, "received");
  assert.equal(completed.items[0]!.receivedQuantity, 10);
  assert.equal(await stock(product.id), 10);
  const receipts = await service.listWarehouseReceipts({ type: "supplier_purchase" });
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0]!.counterparty?.name, "Roastery");
});

test("completed-sale events deduct stock exactly once and atomically", { skip }, async () => {
  const coffee = await createProduct();
  const bread = await createProduct("5901234123457", "Bread");
  await service.adjustStock({ productId: coffee.id, delta: 3, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "c" });
  await service.adjustStock({ productId: bread.id, delta: 1, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "b" });

  const sale = { eventId: "sale-completed-1", saleId: "order-1", occurredAt: new Date().toISOString(), items: [{ productId: coffee.id, quantity: 2 }] };
  assert.equal((await repository.applySaleCompleted(sale)).replayed, false);
  const replay = await repository.applySaleCompleted(sale);
  assert.equal(replay.replayed, true);
  assert.equal(replay.movements.length, 1);
  await assert.rejects(repository.applySaleCompleted({ ...sale, items: [{ productId: coffee.id, quantity: 1 }] }), ConflictError);

  // Bread is short: nothing in this sale may be applied.
  await assert.rejects(repository.applySaleCompleted({ ...sale, eventId: "sale-completed-2", items: [{ productId: coffee.id, quantity: 1 }, { productId: bread.id, quantity: 2 }] }), ConflictError);
  assert.equal(await stock(coffee.id), 1);
  assert.equal(await stock(bread.id), 1);
  assert.equal((await db.query("SELECT 1 FROM app.processedsaleevent WHERE eventid = 'sale-completed-2'")).rowCount, 0);
});

test("duplicate sale lines are summed, and a refused sale can be retried after restocking", { skip }, async () => {
  const coffee = await createProduct();
  await service.adjustStock({ productId: coffee.id, delta: 3, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "c" });
  const occurredAt = new Date().toISOString();

  const tooMany = { eventId: "dup-lines", saleId: "order-dup", occurredAt, items: [{ productId: coffee.id, quantity: 2 }, { productId: coffee.id, quantity: 2 }] };
  await assert.rejects(repository.applySaleCompleted(tooMany), ConflictError);
  assert.equal(await stock(coffee.id), 3);
  assert.equal((await db.query("SELECT 1 FROM app.processedsaleevent WHERE eventid = 'dup-lines'")).rowCount, 0, "the refused event is not recorded");

  await service.adjustStock({ productId: coffee.id, delta: 1, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "restock" });
  const applied = await repository.applySaleCompleted(tooMany);
  assert.equal(applied.replayed, false);
  assert.equal(applied.movements.length, 1, "one movement per product");
  assert.equal(applied.movements[0]?.delta, -4);
  assert.equal(await stock(coffee.id), 0);

  await assert.rejects(repository.applySaleCompleted({ eventId: "bad-qty", saleId: "order-bad", occurredAt, items: [{ productId: coffee.id, quantity: 0 }] }), ValidationError);
  await assert.rejects(repository.applySaleCompleted({ eventId: "missing", saleId: "order-missing", occurredAt, items: [{ productId: "999999", quantity: 1 }] }), NotFoundError);
  assert.equal((await db.query("SELECT 1 FROM app.processedsaleevent WHERE eventid IN ('bad-qty', 'missing')")).rowCount, 0);
});

test("concurrent checkouts cannot oversell, duplicates apply once, and opposite lock orders do not deadlock", { skip }, async () => {
  const milk = await createProduct("96385074", "Oat milk");
  const bread = await createProduct("5901234123457", "Bread");
  await service.adjustStock({ productId: milk.id, delta: 10, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "m" });
  await service.adjustStock({ productId: bread.id, delta: 100, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "b" });
  const occurredAt = new Date().toISOString();

  const results = await Promise.allSettled(Array.from({ length: 25 }, (_, index) =>
    repository.applySaleCompleted({ eventId: `milk-${index}`, saleId: `s-${index}`, occurredAt, items: [{ productId: milk.id, quantity: 1 }] })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 10);
  assert.ok(results.every((r) => r.status === "fulfilled" || r.reason instanceof ConflictError));
  assert.equal(await stock(milk.id), 0);

  const duplicate = { eventId: "dup", saleId: "s-dup", occurredAt, items: [{ productId: bread.id, quantity: 1 }] };
  const duplicates = await Promise.all(Array.from({ length: 5 }, () => repository.applySaleCompleted(duplicate)));
  assert.equal(duplicates.filter((r) => !r.replayed).length, 1);
  assert.equal(await stock(bread.id), 99);

  await service.adjustStock({ productId: milk.id, delta: 100, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: "m2" });
  await Promise.all(Array.from({ length: 20 }, (_, index) => repository.applySaleCompleted({
    eventId: `mixed-${index}`, saleId: `m-${index}`, occurredAt,
    items: index % 2 ? [{ productId: milk.id, quantity: 1 }, { productId: bread.id, quantity: 1 }] : [{ productId: bread.id, quantity: 1 }, { productId: milk.id, quantity: 1 }],
  })));
  assert.equal(await stock(milk.id), 80);
  assert.equal(await stock(bread.id), 79);
});

test("concurrent reservations never exceed the stock and do not deadlock", { skip }, async () => {
  const coffee = await createProduct();
  const bread = await createProduct("5901234123457", "Bread");
  for (const product of [coffee, bread]) {
    await service.adjustStock({ productId: product.id, delta: 5, reason: "manual_adjustment", employeeId: EMPLOYEE, idempotencyKey: `stock-${product.id}` });
  }
  const now = "2026-01-02T03:00:00.000Z";
  const expiresAt = "2026-01-02T03:30:00.000Z";
  const lines = [{ productId: coffee.id, quantity: 1 }, { productId: bread.id, quantity: 1 }];
  const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    repository.reserveStock({ saleId: `r-${index}`, items: index % 2 ? lines : [...lines].reverse(), now, expiresAt })));
  assert.equal(results.filter((shortages) => shortages.length === 0).length, 5);
  assert.equal(await stock(coffee.id), 5);

  const winner = results.findIndex((shortages) => shortages.length === 0);
  assert.deepEqual(await repository.reserveStock({ saleId: `r-${winner}`, items: lines, now, expiresAt }), [], "an order can renew its own hold");
  assert.deepEqual(await repository.reserveStock({ saleId: "late", items: [lines[0]!], now, expiresAt }), [{ productId: coffee.id, available: 0 }]);
  await repository.releaseStock(`r-${winner}`);
  assert.deepEqual(await repository.reserveStock({ saleId: "late", items: [lines[0]!], now, expiresAt }), []);
});

test("a completed sale ends its reservation for good, and expired reservations stop counting", { skip }, async () => {
  const coffee = await createProduct();
  await service.adjustStock({ productId: coffee.id, delta: 3, reason: "manual_adjustment", employeeId: EMPLOYEE, idempotencyKey: "stock" });
  const hold = (saleId: string, quantity: number, now: string) => repository.reserveStock({
    saleId, items: [{ productId: coffee.id, quantity }], now, expiresAt: new Date(Date.parse(now) + 60_000).toISOString(),
  });
  const start = "2026-01-02T03:00:00.000Z";
  assert.deepEqual(await hold("paid", 1, start), []);
  await repository.applySaleCompleted({ eventId: "e-paid", saleId: "paid", occurredAt: start, items: [{ productId: coffee.id, quantity: 1 }] });
  assert.deepEqual(await hold("paid", 1, start), [], "a late renewal of an applied sale holds nothing");
  assert.equal((await db.query("SELECT 1 FROM app.stockreservation")).rowCount, 0);
  assert.deepEqual(await hold("abandoned", 2, start), []);
  assert.deepEqual(await hold("next", 2, start), [{ productId: coffee.id, available: 0 }]);
  assert.equal(await repository.heldQuantity(coffee.id, start), 2);
  assert.equal(await repository.heldQuantity(coffee.id, "2026-01-02T03:01:00.000Z"), 0);
  assert.equal(await repository.heldQuantity("not-a-number", start), 0);
  assert.deepEqual(await hold("next", 2, "2026-01-02T03:01:00.000Z"), []);
});

test("simultaneous requests cannot receive the same delivery twice", { skip }, async () => {
  const product = await createProduct();
  const supplier = await service.createSupplier({ name: "Roastery" });
  const delivery = { supplierId: supplier.id, supplierDeliveryReference: "NOTE-1", items: [{ ean: product.ean, quantity: 4 }], receivedByEmployeeId: EMPLOYEE };
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => service.receiveDelivery({ ...delivery, idempotencyKey: `note-${index}` })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.ok(results.every((result) => result.status === "fulfilled" || result.reason instanceof ConflictError));
  assert.equal(await stock(product.id), 4);
});

test("simultaneous retries of one delivery all get the original receipt", { skip }, async () => {
  const product = await createProduct();
  const supplier = await service.createSupplier({ name: "Roastery" });
  await service.assignProductSupplier(product.id, supplier.id);
  for (let round = 0; round < 10; round += 1) {
    const order = await service.createSupplyOrder({ supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 1 }], createdByEmployeeId: EMPLOYEE });
    await service.submitSupplyOrder(order.id);
    const delivery = { supplyOrderId: order.id, supplierDeliveryReference: `R-${round}`, idempotencyKey: `retry-${round}`, items: [{ ean: product.ean, quantity: 1 }], receivedByEmployeeId: EMPLOYEE };
    const results = await Promise.all(Array.from({ length: 6 }, () => service.receiveDelivery(delivery)));
    assert.equal(results.filter((result) => !result.replayed).length, 1);
    assert.equal(new Set(results.map((result) => result.receipt.id)).size, 1);
  }
  assert.equal(await stock(product.id), 10);
});

test("creating supply orders does not deadlock with sales of the same products", { skip }, async () => {
  const supplier = await service.createSupplier({ name: "Roastery" });
  const products = [await createProduct(), await createProduct("5901234123457", "Bread"), await createProduct("96385074", "Oat milk")];
  for (const [index, product] of products.entries()) {
    await service.assignProductSupplier(product.id, supplier.id);
    await service.adjustStock({ productId: product.id, delta: 1000, reason: "correction", employeeId: EMPLOYEE, idempotencyKey: `s-${index}` });
  }
  const deadlocks = async () => Number((await db.query("SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()")).rows[0]!.deadlocks);
  const before = await deadlocks();
  const items = [...products].reverse().map((product) => ({ productId: product.id, orderedQuantity: 1 }));
  const occurredAt = new Date().toISOString();
  await Promise.all(Array.from({ length: 200 }, (_, index) => index % 2
    ? service.createSupplyOrder({ supplierId: supplier.id, items, createdByEmployeeId: EMPLOYEE })
    : repository.applySaleCompleted({ eventId: `d-${index}`, saleId: `d-${index}`, occurredAt, items: products.map((product) => ({ productId: product.id, quantity: 1 })) })));
  await db.query("SELECT pg_stat_force_next_flush()");
  assert.equal(await deadlocks(), before);
  const orders = await service.listSupplyOrders({});
  assert.deepEqual(orders[0]!.items.map((item) => item.productId), items.map((item) => item.productId), "lines keep the order entered");
});

test("simultaneous edits of the same product values: only one wins", { skip }, async () => {
  const product = await createProduct();
  const expected = { name: product.name, ean: product.ean, active: true };
  const results = await Promise.allSettled(["A", "B", "C", "D"].map((name) => service.updateProduct(product.id, { name, expected })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.ok(results.every((result) => result.status === "fulfilled" || result.reason instanceof ConflictError));
});
