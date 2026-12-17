import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadConfig } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { createEmployeesRouter, resolveEmployeeAuthorization } from "../src/modules/employees/index.js";
import { createInventoryModule } from "../src/modules/inventory/index.js";
import { createSalesRouter } from "../src/modules/sales/index.js";
import type { ModuleContext } from "../src/modules/module-context.js";
import { requirePermissions, requireRoles } from "../src/http/middleware/authorize.js";
import { authenticate } from "../src/http/middleware/authenticate.js";
import { SessionService } from "../src/shared/auth/session-service.js";
import { FakeSessionStore } from "../test-support/fake-session-store.js";
import { FakeLogger } from "../test-support/fake-logger.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/infrastructure/memory/inventory.repository.js";
import { calculatePricing } from "../src/modules/inventory/domain/pricing.js";
import { sampleProducts } from "../src/modules/sales/infrastructure/memory/fixtures.js";
import { MemoryProductCatalogRepository } from "../src/modules/sales/infrastructure/memory/memory-repositories.js";
import { InMemoryEmployeeRepository } from "../src/modules/employees/infrastructure/memory/employee.repository.js";
import { ScryptPasswordHasher } from "../src/modules/employees/application/password-hasher.js";

async function withEmployeeApp(run: (baseUrl: string, employeeRepository: InMemoryEmployeeRepository) => Promise<void>) {
  const previousDemoMode = process.env.EMPLOYEES_DEMO_MODE;
  process.env.EMPLOYEES_DEMO_MODE = "true";
  const config = loadConfig({ NODE_ENV: "development", SESSION_SECRET: "employee-test-secret" });
  const logger = new FakeLogger();
  const employeeRepository = new InMemoryEmployeeRepository();
  const employeeDependencies = { employees: employeeRepository, audit: employeeRepository, passwords: new ScryptPasswordHasher() };
  const sessions = new SessionService(new FakeSessionStore(), { resolveUser: (userId) => resolveEmployeeAuthorization(userId, employeeRepository) }, config);
  const context: ModuleContext = {
    config,
    logger,
    sessions,
    authenticate: authenticate(config, sessions, logger),
    requireRoles: (roles) => requireRoles(roles, logger),
    requirePermissions: (permissions) => requirePermissions(permissions, logger),
  };
  const inventoryRepository = new InMemoryInventoryRepository();
  const seededAt = new Date().toISOString();
  await Promise.all(sampleProducts.map((product) => inventoryRepository.createProduct({
    id: product.productId,
    name: product.name,
    ean: product.ean,
    active: product.active,
    pricing: calculatePricing(Math.floor(product.unitPriceMinor * 0.6), product.unitPriceMinor, product.currency, seededAt),
    stockQuantity: product.active ? 100 : 0,
    reorderLevel: null,
    locationIds: [],
    createdAt: seededAt,
    updatedAt: seededAt,
    version: 1,
  })));
  const salesCatalog = new MemoryProductCatalogRepository(sampleProducts);
  const inventory = createInventoryModule(context, {
    repository: inventoryRepository,
    catalogPublisher: {
      async publish(event) {
        await salesCatalog.replace({
          productId: event.product.id,
          ean: event.product.ean,
          name: event.product.name,
          active: event.product.active,
          unitPriceMinor: event.product.salePriceMinor,
          currency: event.product.currency,
          catalogUpdatedAt: event.changedAt,
        });
      },
    },
  });
  const server = createServer(createApp({ config, logger, modules: {
    employees: createEmployeesRouter(context, employeeDependencies),
    inventory: inventory.router,
    sales: createSalesRouter(context, {
      productCatalog: salesCatalog,
      inventorySalesPort: { publish: (event) => inventory.saleCompletedConsumer.consume(event).then(() => undefined) },
    }),
  } }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}`, employeeRepository);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (previousDemoMode === undefined) delete process.env.EMPLOYEES_DEMO_MODE;
    else process.env.EMPLOYEES_DEMO_MODE = previousDemoMode;
  }
}

async function login(baseUrl: string, username: string) {
  const response = await fetch(`${baseUrl}/api/employees/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: "pass123" }),
  });
  const body = await response.json() as { data: { user: { role: string } } };
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert(cookie, "login should set the shared session cookie");
  return { cookie, user: body.data.user };
}

test("Employees login issues a shared session and the shared middleware enforces permissions", async () => {
  await withEmployeeApp(async (baseUrl) => {
    const manager = await login(baseUrl, "manager1");
    const sharedSessionResponse = await fetch(`${baseUrl}/api/employees/session`, { headers: { Cookie: manager.cookie } });
    assert.equal(sharedSessionResponse.status, 200);
    const sharedSessionBody = await sharedSessionResponse.json() as { data: { user: { username: string; role: string } } };
    assert.equal(sharedSessionBody.data.user.username, "manager1");
    assert.equal(sharedSessionBody.data.user.role, "Sales Manager");
    const listResponse = await fetch(`${baseUrl}/api/employees/employees`, { headers: { Cookie: manager.cookie } });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json() as { data: Array<{ username: string }> };
    assert(listBody.data.some((employee) => employee.username === "admin1"));

    const cashier = await login(baseUrl, "cashier1");
    const deniedResponse = await fetch(`${baseUrl}/api/employees/employees`, { headers: { Cookie: cashier.cookie } });
    assert.equal(deniedResponse.status, 403);
    const salesResponse = await fetch(`${baseUrl}/api/sales/products/4006381333931`, { headers: { Cookie: cashier.cookie } });
    assert.equal(salesResponse.status, 200);

    const warehouse = await login(baseUrl, "warehouse1");
    const inventoryResponse = await fetch(`${baseUrl}/api/inventory/products?limit=100`, { headers: { Cookie: warehouse.cookie } });
    assert.equal(inventoryResponse.status, 200);
    const unauthorizedSalesResponse = await fetch(`${baseUrl}/api/sales/products/4006381333931`, { headers: { Cookie: warehouse.cookie } });
    assert.equal(unauthorizedSalesResponse.status, 403);

    const logoutResponse = await fetch(`${baseUrl}/api/employees/logout`, { method: "POST", headers: { Cookie: manager.cookie } });
    assert.equal(logoutResponse.status, 200);
    const expiredSessionResponse = await fetch(`${baseUrl}/api/employees/session`, { headers: { Cookie: manager.cookie } });
    assert.equal(expiredSessionResponse.status, 401);
  });
});

test("Employees account creation is visible to the shared session resolver", async () => {
  await withEmployeeApp(async (baseUrl, employeeRepository) => {
    const admin = await login(baseUrl, "admin1");
    const createResponse = await fetch(`${baseUrl}/api/employees/employees`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ firstName: "Test", lastName: "Cashier", email: "test.cashier@example.test", username: "test-cashier", password: "test-password", role: "Cashier" }),
    });
    assert.equal(createResponse.status, 201);
    const authorization = await resolveEmployeeAuthorization("employee-6", employeeRepository);
    assert.deepEqual(authorization?.roles, ["cashier"]);
  });
});

test("employee checkout and payment update inventory exactly once", async () => {
  await withEmployeeApp(async (baseUrl) => {
    const cashier = await login(baseUrl, "cashier1");
    const warehouse = await login(baseUrl, "warehouse1");
    const priceUpdate = await fetch(`${baseUrl}/api/inventory/products/product-1/pricing`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: warehouse.cookie },
      body: JSON.stringify({ buyInPriceMinor: 420, salePriceMinor: 700, currency: "EUR" }),
    });
    assert.equal(priceUpdate.status, 200);
    const replicatedProductResponse = await fetch(`${baseUrl}/api/sales/products/4006381333931`, { headers: { Cookie: cashier.cookie } });
    const replicatedProductBody = await replicatedProductResponse.json() as { data: { product: { unitPriceMinor: number } } };
    assert.equal(replicatedProductBody.data.product.unitPriceMinor, 700);

    const headers = { "Content-Type": "application/json", Cookie: cashier.cookie };
    const cartResponse = await fetch(`${baseUrl}/api/sales/carts`, { method: "POST", headers, body: JSON.stringify({ customerId: "customer-1" }) });
    const cartBody = await cartResponse.json() as { data: { cart: { id: string } } };
    assert.equal(cartResponse.status, 201);
    const cartId = cartBody.data.cart.id;

    const itemResponse = await fetch(`${baseUrl}/api/sales/carts/${cartId}/items`, {
      method: "POST", headers, body: JSON.stringify({ ean: "4006381333931", quantity: 2 }),
    });
    assert.equal(itemResponse.status, 200);
    const orderResponse = await fetch(`${baseUrl}/api/sales/orders`, {
      method: "POST", headers: { ...headers, "Idempotency-Key": "checkout-integration-1" },
      body: JSON.stringify({ cartId, customerId: "customer-1" }),
    });
    const orderBody = await orderResponse.json() as { data: { order: { id: string; employeeId: string; totalMinor: number } } };
    assert.equal(orderResponse.status, 201);
    assert.equal(orderBody.data.order.employeeId, "4");

    const paymentRequest = () => fetch(`${baseUrl}/api/sales/orders/${orderBody.data.order.id}/payments/cash/confirm`, {
      method: "POST", headers: { ...headers, "Idempotency-Key": "cash-integration-1" },
      body: JSON.stringify({ amountReceivedMinor: orderBody.data.order.totalMinor }),
    });
    const paymentResponse = await paymentRequest();
    assert.equal(paymentResponse.status, 201);
    const retryResponse = await paymentRequest();
    assert.equal(retryResponse.status, 201);
    const inventoryResponse = await fetch(`${baseUrl}/api/inventory/products?limit=100`, { headers: { Cookie: warehouse.cookie } });
    const inventoryBody = await inventoryResponse.json() as { data: { items: Array<{ id: string; stockQuantity: number }> } };
    assert.equal(inventoryBody.data.items.find((product) => product.id === "product-1")?.stockQuantity, 98);
  });
});
