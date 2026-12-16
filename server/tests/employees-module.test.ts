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

async function withEmployeeApp(run: (baseUrl: string) => Promise<void>) {
  const previousDemoMode = process.env.EMPLOYEES_DEMO_MODE;
  process.env.EMPLOYEES_DEMO_MODE = "true";
  const config = loadConfig({ NODE_ENV: "development", SESSION_SECRET: "employee-test-secret" });
  const logger = new FakeLogger();
  const sessions = new SessionService(new FakeSessionStore(), { resolveUser: resolveEmployeeAuthorization }, config);
  const context: ModuleContext = {
    config,
    logger,
    sessions,
    authenticate: authenticate(config, sessions, logger),
    requireRoles: (roles) => requireRoles(roles, logger),
    requirePermissions: (permissions) => requirePermissions(permissions, logger),
  };
  const inventory = createInventoryModule(context);
  const server = createServer(createApp({ config, logger, modules: {
    employees: createEmployeesRouter(context),
    inventory: inventory.router,
    sales: createSalesRouter(context),
  } }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}`);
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
  });
});

test("Employees account creation is visible to the shared session resolver", async () => {
  await withEmployeeApp(async (baseUrl) => {
    const admin = await login(baseUrl, "admin1");
    const createResponse = await fetch(`${baseUrl}/api/employees/employees`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ firstName: "Test", lastName: "Cashier", email: "test.cashier@example.test", username: "test-cashier", password: "test-password", role: "Cashier" }),
    });
    assert.equal(createResponse.status, 201);
    const authorization = resolveEmployeeAuthorization("employee-6");
    assert.deepEqual(authorization?.roles, ["cashier"]);
  });
});
