import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadConfig } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { authenticate } from "../src/http/middleware/authenticate.js";
import { requirePermissions, requireRoles } from "../src/http/middleware/authorize.js";
import { calculatePricing } from "../src/modules/inventory/domain/pricing.js";
import { isValidEan } from "../src/modules/inventory/domain/ean.js";
import { DefaultInventoryService } from "../src/modules/inventory/application/inventory.service.js";
import { SaleCompletedConsumer } from "../src/modules/inventory/application/sale-completed.consumer.js";
import { CatalogOutboxDispatcher } from "../src/modules/inventory/application/catalog-outbox.dispatcher.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/infrastructure/memory/inventory.repository.js";
import { InMemoryInventoryOutbox } from "../src/modules/inventory/infrastructure/memory/inventory-outbox.js";
import { toCatalogProductChangedEvent } from "../src/modules/inventory/contracts/events.js";
import { createInventoryModule } from "../src/modules/inventory/index.js";
import { inventoryPermissions } from "../src/modules/inventory/inventory-permissions.js";
import type { CatalogProductChangedEvent, SalesReceiptReader } from "../src/modules/inventory/contracts/events.js";
import type { Product } from "../src/modules/inventory/domain/models.js";
import { SessionService } from "../src/shared/auth/session-service.js";
import type { Permission } from "../src/shared/types/identifiers.js";
import type { ModuleContext } from "../src/modules/module-context.js";
import { FakeLogger } from "../test-support/fake-logger.js";
import { FakeSessionStore } from "../test-support/fake-session-store.js";

const EAN = "4006381333931";
const OTHER_EAN = "5901234123457";
const NOW = new Date("2026-02-03T04:05:06.000Z");

function fixture(options: {
  readonly publisher?: { publish(event: CatalogProductChangedEvent): Promise<void> };
  readonly salesReceiptReader?: SalesReceiptReader;
} = {}) {
  let nextId = 0;
  let time = new Date(NOW);
  const repository = new InMemoryInventoryRepository();
  const service = new DefaultInventoryService(
    repository,
    () => new Date(time),
    () => `test-id-${++nextId}`,
    options.salesReceiptReader,
    options.publisher,
  );
  return {
    repository,
    service,
    advanceTime(milliseconds: number) { time = new Date(time.getTime() + milliseconds); },
    get time() { return new Date(time); },
  };
}

async function createProduct(service: DefaultInventoryService, overrides: Partial<{
  name: string; ean: string; buyInPriceMinor: number; salePriceMinor: number; currency: string;
}> = {}) {
  return service.createProduct({
    name: overrides.name ?? "Coffee",
    ean: overrides.ean ?? EAN,
    buyInPriceMinor: overrides.buyInPriceMinor ?? 120,
    salePriceMinor: overrides.salePriceMinor ?? 250,
    currency: overrides.currency ?? "EUR",
  });
}

test("Inventory EAN validation preserves supported lengths and rejects malformed codes", () => {
  assert.equal(isValidEan(EAN), true);
  assert.equal(isValidEan("96385074"), true);
  assert.equal(isValidEan("10012345000017"), true);
  assert.equal(isValidEan("4006381333932"), false);
  assert.equal(isValidEan("1234567"), false);
  assert.equal(isValidEan("40063813339a1"), false);
});

test("pricing uses minor units and handles loss, break-even, zero price, and invalid input", () => {
  assert.deepEqual(calculatePricing(100, 150, "EUR", NOW.toISOString()), {
    buyInPriceMinor: 100,
    salePriceMinor: 150,
    currency: "EUR",
    grossProfitMinor: 50,
    grossMarginPercent: (50 / 150) * 100,
    updatedAt: NOW.toISOString(),
  });
  assert.equal(calculatePricing(150, 100, "EUR", NOW.toISOString()).grossProfitMinor, -50);
  assert.equal(calculatePricing(100, 100, "EUR", NOW.toISOString()).grossMarginPercent, 0);
  assert.equal(calculatePricing(0, 0, "EUR", NOW.toISOString()).grossMarginPercent, null);
  assert.throws(() => calculatePricing(1.5, 2, "EUR", NOW.toISOString()));
  assert.throws(() => calculatePricing(1, 2, "eur", NOW.toISOString()));
});

test("product create, lookup, update, uniqueness, and catalog publication work", async () => {
  const published: CatalogProductChangedEvent[] = [];
  const { service } = fixture({ publisher: { async publish(event) { published.push(event); } } });
  const product = await createProduct(service, { name: "  Coffee  " });
  assert.equal(product.name, "Coffee");
  assert.equal((await service.getProductByEan(EAN)).id, product.id);
  assert.equal(published[0]?.product.ean, EAN);
  assert.equal(published[0]?.product.salePriceMinor, 250);

  const updated = await service.updateProduct(product.id, { name: "Coffee beans", active: false });
  assert.equal(updated.name, "Coffee beans");
  assert.equal(updated.active, false);
  assert.equal(updated.version, 2);
  assert.equal(published[1]?.product.active, false);
  await assert.rejects(createProduct(service, { ean: EAN }), /already exists/);
  await assert.rejects(service.updateProduct(product.id, { ean: "bad" }));
  await assert.rejects(service.updateProduct(product.id, { name: "  " }));
});

test("product pricing updates publish only approved catalog fields", async () => {
  const published: CatalogProductChangedEvent[] = [];
  const { service } = fixture({ publisher: { async publish(event) { published.push(event); } } });
  const product = await createProduct(service);
  const updated = await service.updatePricing(product.id, { buyInPriceMinor: 130, salePriceMinor: 300, currency: "EUR" });
  assert.equal(updated.pricing.grossProfitMinor, 170);
  assert.equal(published[1]?.product.salePriceMinor, 300);
  assert.equal("stockQuantity" in (published[1]?.product ?? {}), false);
  assert.equal("supplier" in (published[1]?.product ?? {}), false);
  await assert.rejects(service.updatePricing(product.id, { buyInPriceMinor: -1, salePriceMinor: 300, currency: "EUR" }));
});

test("stock adjustment is validated, idempotent, and prevents negative stock", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const request = {
    productId: product.id,
    delta: 5,
    reason: "manual_adjustment" as const,
    employeeId: "employee-7",
    idempotencyKey: "adjustment-1",
  };
  const first = await service.adjustStock(request);
  assert.equal(first.adjustment.quantityAfter, 5);
  const replay = await service.adjustStock(request);
  assert.equal(replay.replayed, true);
  assert.equal((await service.getProduct(product.id)).stockQuantity, 5);
  await assert.rejects(service.adjustStock({ ...request, delta: 6 }), /different stock adjustment/);
  await assert.rejects(async () => service.adjustStock({ ...request, idempotencyKey: "zero", delta: 0 }));
  await assert.rejects(service.adjustStock({ ...request, idempotencyKey: "negative", delta: -6 }));
  assert.equal((await service.getProduct(product.id)).stockQuantity, 5);
});

test("supplier records and product associations reject duplicate references", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const supplier = await service.createSupplier({ name: "North Supply", externalReference: "NS-1", email: "ops@example.test" });
  await service.assignProductSupplier(product.id, supplier.id, "COFFEE-01");
  assert.equal((await service.listProductSuppliers(product.id))[0]?.id, supplier.id);
  assert.equal((await service.listSupplierProducts(supplier.id))[0]?.id, product.id);
  await assert.rejects(service.createSupplier({ name: "Duplicate", externalReference: "NS-1" }), /already exists/);
  await assert.rejects(service.assignProductSupplier(product.id, supplier.id), /already associated/);
  await assert.rejects(service.createSupplier({ name: "Bad email", email: "not-an-email" }));
});

test("locations can be created, assigned, filtered, and removed", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const location = await service.createLocation({ code: "A-01", name: "Aisle 1", description: "Front shelf" });
  assert.equal((await service.assignProductLocation(product.id, location.id)).id, location.id);
  assert.equal((await service.listProducts({ locationId: location.id })).length, 1);
  await assert.rejects(service.assignProductLocation(product.id, location.id), /already associated/);
  await assert.rejects(service.createLocation({ code: "a-01", name: "Duplicate" }), /already exists/);
  await service.removeProductLocation(product.id, location.id);
  assert.equal((await service.listProducts({ locationId: location.id })).length, 0);
});

test("supply orders snapshot product pricing and progress through partial and complete receipts", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const supplier = await service.createSupplier({ name: "North Supply" });
  await service.assignProductSupplier(product.id, supplier.id);
  const order = await service.createSupplyOrder({
    supplierId: supplier.id,
    items: [{ productId: product.id, orderedQuantity: 5 }],
    createdByEmployeeId: "employee-3",
  });
  assert.equal(order.status, "draft");
  assert.equal(order.items[0]?.unitBuyInPriceMinorSnapshot, 120);
  const submitted = await service.submitSupplyOrder(order.id);
  assert.equal(submitted.status, "submitted");
  const lineId = submitted.items[0]!.id;

  const input = {
    supplierId: supplier.id,
    supplyOrderId: order.id,
    idempotencyKey: "delivery-1",
    items: [{ ean: EAN, quantity: 2, supplyOrderItemId: lineId }],
    receivedByEmployeeId: "employee-3",
  };
  const first = await service.receiveDelivery(input);
  assert.equal(first.replayed, false);
  assert.equal((await service.getSupplyOrder(order.id)).status, "partially_received");
  const replay = await service.receiveDelivery(input);
  assert.equal(replay.replayed, true);
  await assert.rejects(service.receiveDelivery({ ...input, items: [{ ean: EAN, quantity: 1, supplyOrderItemId: lineId }] }), /different delivery receipt/);
  assert.equal((await service.getProduct(product.id)).stockQuantity, 2);

  await service.receiveDelivery({ ...input, idempotencyKey: "delivery-2", items: [{ ean: EAN, quantity: 3, supplyOrderItemId: lineId }] });
  const completed = await service.getSupplyOrder(order.id);
  assert.equal(completed.status, "received");
  assert.equal(completed.items[0]?.receivedQuantity, 5);
  assert.equal((await service.getProduct(product.id)).stockQuantity, 5);
});

test("supply order lifecycle rejects repeated submission and receiving after cancellation", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const supplier = await service.createSupplier({ name: "North Supply" });
  await service.assignProductSupplier(product.id, supplier.id);
  const order = await service.createSupplyOrder({ supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 2 }], createdByEmployeeId: "employee-3" });
  await assert.rejects(service.cancelSupplyOrder(order.id, ""));
  const cancelled = await service.cancelSupplyOrder(order.id, "Supplier unavailable");
  assert.equal(cancelled.status, "cancelled");
  await assert.rejects(service.submitSupplyOrder(order.id), /Only draft/);
  await assert.rejects(service.receiveDelivery({
    supplierId: supplier.id,
    supplyOrderId: order.id,
    idempotencyKey: "cancelled-order-delivery",
    items: [{ ean: EAN, quantity: 1 }],
    receivedByEmployeeId: "employee-3",
  }), /not open for receiving/);
  assert.equal((await service.getProduct(product.id)).stockQuantity, 0);
});

test("goods on order can be received, or the rest cancelled, after the product and supplier are deactivated", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const supplier = await service.createSupplier({ name: "North Supply" });
  await service.assignProductSupplier(product.id, supplier.id);
  const order = await service.createSupplyOrder({ supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 5 }], createdByEmployeeId: "employee-3" });
  await service.submitSupplyOrder(order.id);
  const delivery = { supplyOrderId: order.id, items: [{ ean: EAN, quantity: 2 }], receivedByEmployeeId: "employee-3" };
  await service.receiveDelivery({ ...delivery, idempotencyKey: "first" });
  await service.updateProduct(product.id, { active: false });
  await service.updateSupplier(supplier.id, { active: false });

  await service.receiveDelivery({ ...delivery, idempotencyKey: "second" });
  assert.equal((await service.getProduct(product.id)).stockQuantity, 4);
  await assert.rejects(service.receiveDelivery({ ...delivery, supplyOrderId: undefined, supplierId: supplier.id, idempotencyKey: "direct" }), /Inactive products/);

  const cancelled = await service.cancelSupplyOrder(order.id, "Supplier closed");
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.items[0]?.receivedQuantity, 4, "received goods stay on record");
  assert.equal((await service.getProduct(product.id)).stockQuantity, 4);
});

test("product edits based on outdated values are refused, but stock changes do not block them", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const seen = { name: product.name, ean: product.ean, active: true };
  await service.adjustStock({ productId: product.id, delta: 1, reason: "correction", employeeId: "e1", idempotencyKey: "stock" });
  await service.updateProduct(product.id, { name: "First edit", expected: seen });
  await assert.rejects(service.updateProduct(product.id, { name: "Second edit", expected: seen }), /changed by someone else/);
  assert.equal((await service.getProduct(product.id)).name, "First edit");

  const { buyInPriceMinor, salePriceMinor, currency } = product.pricing;
  const expected = { buyInPriceMinor, salePriceMinor, currency };
  await service.updatePricing(product.id, { ...expected, salePriceMinor: salePriceMinor + 100, expected });
  await assert.rejects(service.updatePricing(product.id, { ...expected, salePriceMinor: salePriceMinor + 200, expected }), /changed by someone else/);
  assert.equal((await service.getProduct(product.id)).pricing.salePriceMinor, salePriceMinor + 100);
});

test("delivery rejects over-receipt and invalid lines without changing stock", async () => {
  const { service } = fixture();
  const product = await createProduct(service);
  const supplier = await service.createSupplier({ name: "North Supply" });
  await service.assignProductSupplier(product.id, supplier.id);
  const order = await service.createSupplyOrder({ supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 2 }], createdByEmployeeId: "employee-3" });
  await service.submitSupplyOrder(order.id);
  const before = (await service.getProduct(product.id)).stockQuantity;
  await assert.rejects(service.receiveDelivery({
    supplierId: supplier.id,
    supplyOrderId: order.id,
    idempotencyKey: "over-receipt",
    items: [{ ean: EAN, quantity: 3 }],
    receivedByEmployeeId: "employee-3",
  }), /exceeds the ordered quantity/);
  await assert.rejects(service.receiveDelivery({
    supplierId: supplier.id,
    idempotencyKey: "bad-ean",
    items: [{ ean: "invalid", quantity: 1 }],
    receivedByEmployeeId: "employee-3",
  }));
  assert.equal((await service.getProduct(product.id)).stockQuantity, before);
});

test("reorder query includes equal and below threshold but excludes above and unset levels", async () => {
  const { service } = fixture();
  const equal = await createProduct(service);
  const below = await createProduct(service, { ean: OTHER_EAN, name: "Bread" });
  const above = await createProduct(service, { ean: "96385074", name: "Water" });
  await service.setReorderLevel(equal.id, 5);
  await service.setReorderLevel(below.id, 5);
  await service.setReorderLevel(above.id, 5);
  await service.adjustStock({ productId: equal.id, delta: 5, reason: "manual_adjustment", employeeId: "e1", idempotencyKey: "equal" });
  await service.adjustStock({ productId: below.id, delta: 4, reason: "manual_adjustment", employeeId: "e1", idempotencyKey: "below" });
  await service.adjustStock({ productId: above.id, delta: 6, reason: "manual_adjustment", employeeId: "e1", idempotencyKey: "above" });
  const ids = (await service.listReorderItems()).map((item) => item.product.id);
  assert.deepEqual(ids.sort(), [equal.id, below.id].sort());
  await assert.rejects(service.setReorderLevel(equal.id, -1));
});

test("sale event consumer deduplicates, rejects conflicts, and avoids partial deductions", async () => {
  const { service, repository } = fixture();
  const product = await createProduct(service);
  await service.adjustStock({ productId: product.id, delta: 10, reason: "manual_adjustment", employeeId: "e1", idempotencyKey: "stock" });
  const consumer = new SaleCompletedConsumer(repository);
  const event = {
    eventId: "sale-event-1", schemaVersion: 1 as const, saleId: "sale-1", occurredAt: NOW.toISOString(),
    items: [{ productId: product.id, quantity: 3 }],
  };
  const first = await consumer.consume(event);
  assert.equal(first.replayed, false);
  assert.equal((await service.getProduct(product.id)).stockQuantity, 7);
  assert.equal((await consumer.consume(event)).replayed, true);
  await assert.rejects(consumer.consume({ ...event, items: [{ productId: product.id, quantity: 4 }] }), /different completed sale/);
  await assert.rejects(consumer.consume({ ...event, eventId: "bad-event", items: [
    { productId: product.id, quantity: 2 }, { productId: "missing-product", quantity: 1 },
  ] }));
  assert.equal((await service.getProduct(product.id)).stockQuantity, 7);
  await assert.rejects(consumer.consume({ ...event, eventId: "invalid-quantity", items: [{ productId: product.id, quantity: 0 }] }));
});

test("catalog outbox retries with the same event ID and marks publication", async () => {
  const testFixture = fixture();
  const { service, advanceTime } = testFixture;
  const product = await createProduct(service);
  const event = toCatalogProductChangedEvent("catalog-event-1", product);
  const outbox = new InMemoryInventoryOutbox();
  await outbox.enqueue(event, testFixture.time.toISOString());
  let shouldFail = true;
  const published: CatalogProductChangedEvent[] = [];
  const dispatcher = new CatalogOutboxDispatcher(outbox, {
    async publish(nextEvent) {
      published.push(nextEvent);
      if (shouldFail) throw new Error("temporary failure");
    },
  }, () => testFixture.time);
  assert.deepEqual(await dispatcher.dispatchBatch(), { published: 0, deferred: 1 });
  assert.equal(outbox.snapshot()[0]?.state, "pending");
  advanceTime(61_000);
  shouldFail = false;
  assert.deepEqual(await dispatcher.dispatchBatch(), { published: 1, deferred: 0 });
  assert.equal(outbox.snapshot()[0]?.state, "published");
  assert.equal(published[0]?.eventId, published[1]?.eventId);
  assert.equal(published[0]?.productVersion, published[1]?.productVersion);
});

test("supplier and customer receipt sources compose with explicit types", async () => {
  const customerReceipt = {
    id: "customer-receipt-1", type: "customer_purchase" as const, occurredAt: NOW.toISOString(),
    lines: [{ productId: "p1", productName: "Coffee", quantity: 1 }],
  };
  const { service } = fixture({ salesReceiptReader: {
    async listCustomerPurchaseReceipts() { return [customerReceipt]; },
    async getCustomerPurchaseReceipt(id) { return id === customerReceipt.id ? customerReceipt : null; },
  } });
  const product = await createProduct(service);
  const supplier = await service.createSupplier({ name: "North Supply" });
  await service.assignProductSupplier(product.id, supplier.id);
  const order = await service.createSupplyOrder({ supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 2 }], createdByEmployeeId: "e1" });
  await service.submitSupplyOrder(order.id);
  await service.receiveDelivery({ supplierId: supplier.id, supplyOrderId: order.id, idempotencyKey: "receipt-1", items: [{ ean: EAN, quantity: 2 }], receivedByEmployeeId: "e1" });
  const receipts = await service.listWarehouseReceipts();
  assert.deepEqual(receipts.map((receipt) => receipt.type).sort(), ["customer_purchase", "supplier_purchase"]);
  assert.equal((await service.getWarehouseReceipt("customer_purchase", customerReceipt.id)).id, customerReceipt.id);
  await assert.rejects(service.getWarehouseReceipt("customer_purchase", "missing"));

  const unavailable = fixture({ salesReceiptReader: {
    async listCustomerPurchaseReceipts() { throw new Error("offline"); },
    async getCustomerPurchaseReceipt() { throw new Error("offline"); },
  } });
  await assert.rejects(unavailable.service.listWarehouseReceipts({ type: "customer_purchase" }), /temporarily unavailable/);
});

async function withInventoryApp(run: (baseUrl: string, context: ModuleContext) => Promise<void>) {
  const config = loadConfig({ NODE_ENV: "test", SESSION_SECRET: "inventory-test-session-secret" });
  const logger = new FakeLogger();
  const store = new FakeSessionStore();
  const rolePermissions: Record<string, readonly Permission[]> = {
    warehouse: Object.values(inventoryPermissions),
    cashier: [],
  };
  const sessions = new SessionService(store, {
    async resolveUser(userId) {
      const permissions = rolePermissions[userId];
      if (!permissions) return null;
      return {
        userId,
        employeeId: userId === "warehouse" ? "employee-3" : "employee-4",
        roles: [userId === "warehouse" ? "warehouse_employee" : "cashier"],
        permissions,
      };
    },
  }, config);
  const context: ModuleContext = {
    config,
    logger,
    sessions,
    authenticate: authenticate(config, sessions, logger),
    requireRoles: (roles) => requireRoles(roles, logger),
    requirePermissions: (permissions) => requirePermissions(permissions, logger),
  };
  const module = createInventoryModule(context);
  const server = createServer(createApp({ config, logger, modules: { inventory: module.router } }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const login = async (userId: string) => {
    const credentials = await sessions.createForVerifiedUser(userId);
    return `${config.session.cookieName}=${credentials.cookieToken}`;
  };
  try {
    await run(baseUrl, context);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  return { login };
}

test("Inventory HTTP enforces auth, permissions, validation, and safe actor identity", async () => {
  await withInventoryApp(async (baseUrl, context) => {
    const sessions = context.sessions;
    const warehouse = await sessions.createForVerifiedUser("warehouse");
    const cashier = await sessions.createForVerifiedUser("cashier");
    const createUrl = `${baseUrl}/api/inventory/products`;
    const productBody = { name: "Coffee", ean: EAN, buyInPriceMinor: 100, salePriceMinor: 200, currency: "EUR" };
    const noAuth = await fetch(createUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(productBody) });
    assert.equal(noAuth.status, 401);
    const denied = await fetch(createUrl, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${cashier.cookieToken}` }, body: JSON.stringify(productBody) });
    assert.equal(denied.status, 403);
    const invalid = await fetch(createUrl, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}` }, body: JSON.stringify({ ...productBody, ean: "bad" }) });
    assert.equal(invalid.status, 422);
    const malformedJson = await fetch(createUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}` },
      body: "{",
    });
    assert.equal(malformedJson.status, 400);
    const createdResponse = await fetch(createUrl, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}` }, body: JSON.stringify(productBody) });
    assert.equal(createdResponse.status, 201);
    const createdBody = await createdResponse.json() as { data: { product: Product } };
    const product = createdBody.data.product;

    const stockUrl = `${baseUrl}/api/inventory/products/${product.id}/stock-adjustments`;
    const missingProduct = await fetch(`${baseUrl}/api/inventory/products/missing-product`, { headers: { Cookie: `bean_counter_session=${warehouse.cookieToken}` } });
    assert.equal(missingProduct.status, 404);
    const missingIdempotencyKey = await fetch(stockUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}` },
      body: JSON.stringify({ delta: 3, reason: "manual_adjustment" }),
    });
    assert.equal(missingIdempotencyKey.status, 422);
    const adjustment = await fetch(stockUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}`, "Idempotency-Key": "http-stock-1" },
      body: JSON.stringify({ delta: 3, reason: "manual_adjustment", employeeId: "forged-actor" }),
    });
    assert.equal(adjustment.status, 422, "caller-supplied actor identity is rejected by request validation");
    const validAdjustment = await fetch(stockUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}`, "Idempotency-Key": "http-stock-1" },
      body: JSON.stringify({ delta: 3, reason: "manual_adjustment" }),
    });
    assert.equal(validAdjustment.status, 201);
    const adjustmentBody = await validAdjustment.json() as { data: { adjustment: { employeeId: string } } };
    assert.equal(adjustmentBody.data.adjustment.employeeId, "employee-3");
    const retry = await fetch(stockUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `bean_counter_session=${warehouse.cookieToken}`, "Idempotency-Key": "http-stock-1" },
      body: JSON.stringify({ delta: 3, reason: "manual_adjustment" }),
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.headers.get("Idempotency-Replayed"), "true");
    const stock = await fetch(`${baseUrl}/api/inventory/products/${product.id}/stock`, { headers: { Cookie: `bean_counter_session=${warehouse.cookieToken}` } });
    const stockBody = await stock.json() as { data: { quantity: number; heldQuantity: number } };
    assert.deepEqual([stockBody.data.quantity, stockBody.data.heldQuantity], [3, 0]);
  });
});
