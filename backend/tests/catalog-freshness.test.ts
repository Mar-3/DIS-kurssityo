import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/app.js";
import type { HealthChecks } from "../src/http/routes/health.routes.js";
import { createSalesModule } from "../src/modules/sales/composition.js";
import { PriceChangedError, ProductInactiveError } from "../src/modules/sales/domain/errors.js";
import type { Product } from "../src/modules/sales/domain/models.js";
import { sampleProducts } from "../src/modules/sales/infrastructure/memory/fixtures.js";
import { MemoryProductCatalogRepository } from "../src/modules/sales/infrastructure/memory/memory-repositories.js";
import { DependencyUnavailableError } from "../src/shared/errors/app-error.js";
import { FakeLogger } from "../test-support/fake-logger.js";
import { createTestConfig } from "../test-support/test-config.js";

const COFFEE = "4006381333931";
const coffee = sampleProducts.find((product) => product.ean === COFFEE)!;

/** The Sales catalog keeps the old product while its owner, Inventory, answers differently. */
async function checkoutWith(findByEan: () => Promise<Product | null>) {
  const sales = createSalesModule({ productCatalog: new MemoryProductCatalogRepository(sampleProducts), catalogSource: { findByEan } });
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  return sales.checkout.checkout({ cartId: cart.id, customerId: "c", employeeId: "4", idempotencyKey: "k" });
}

test("checkout refuses an outdated price even when the Sales catalog still has it", async () => {
  await assert.rejects(checkoutWith(async () => ({ ...coffee, unitPriceMinor: coffee.unitPriceMinor + 100 })), PriceChangedError);
  await assert.rejects(checkoutWith(async () => ({ ...coffee, active: false })), ProductInactiveError);
});

test("checkout uses the Sales catalog while Inventory is unreachable, but does not hide other errors", async () => {
  assert.equal((await checkoutWith(async () => { throw new DependencyUnavailableError(); })).totalMinor, coffee.unitPriceMinor);
  await assert.rejects(checkoutWith(async () => { throw new Error("bug"); }), /bug/);
});

async function health(healthChecks: HealthChecks) {
  const server = createServer(createApp({ config: createTestConfig(), logger: new FakeLogger(), healthChecks }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health`);
    return { status: response.status, body: await response.json() as unknown };
  } finally {
    server.close();
  }
}

test("health names the failing dependency without exposing the error", async () => {
  assert.deepEqual(await health({}), { status: 200, body: { data: { status: "ok" } } });
  assert.deepEqual(
    await health({ salesDatabase: async () => undefined, catalogReplication: async () => { throw new Error("secret detail"); } }),
    { status: 503, body: { data: { status: "unavailable", checks: { salesDatabase: "ok", catalogReplication: "failing" } } } },
  );
});

test("refreshing a cart takes the price checkout will confirm, not the outdated copy", async () => {
  const current = { ...coffee, unitPriceMinor: coffee.unitPriceMinor + 100 };
  const sales = createSalesModule({ productCatalog: new MemoryProductCatalogRepository(sampleProducts), catalogSource: { findByEan: async () => current } });
  const cart = await sales.carts.create();
  await sales.carts.addItem(cart.id, COFFEE, 1);
  const request = { cartId: cart.id, customerId: "c", employeeId: "4", idempotencyKey: "k" };
  await assert.rejects(sales.checkout.checkout(request), PriceChangedError);
  await sales.carts.refreshPrices(cart.id);
  assert.equal((await sales.checkout.checkout(request)).totalMinor, current.unitPriceMinor);
});
