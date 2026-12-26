/**
 * Runs the real server against PostgreSQL with the API's limited logins (postgres/roles), and restarts
 * it after a crash. Opt-in: needs SETUP_TEST_DATABASE_URL, a superuser URL of a disposable server, and
 * `psql`. The tests create their own databases and drop them again. See backend/tests/README.md.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { ApiProcess, DatabaseLink } from "../../test-support/api-process.js";
import { LEGACY_SCHEMAS, MODULES, TestServer, migrationFile, migrations, type Module } from "../../test-support/setup-databases.js";

const url = process.env.SETUP_TEST_DATABASE_URL;
const skip = url ? false : "set SETUP_TEST_DATABASE_URL to run database setup tests";
const server = new TestServer(url ?? "postgresql://unused");
const databases = {} as Record<Module, string>;
const running = new Set<ApiProcess>();
let logins: Record<Module, string>;
let inventoryLink: DatabaseLink;
let api: ApiProcess;

before(async () => {
  if (!url) return;
  await server.start();
  for (const module of MODULES) databases[module] = await server.createFresh(module);
  logins = await server.setUpLogins(databases);
  inventoryLink = new DatabaseLink(logins.inventory);
  await inventoryLink.open();
  api = await startApi({ ...logins, inventory: inventoryLink.url });
  await copyCatalog(databases);
});

after(async () => {
  if (!url) return;
  await Promise.all([...running].map((process) => process.stop()));
  await inventoryLink?.close();
  await server.stop();
});

async function startApi(urls: Record<Module, string>): Promise<ApiProcess> {
  const started = await ApiProcess.start(urls);
  running.add(started);
  return started;
}

/** Stands in for logical replication, which needs two servers. */
async function copyCatalog(from: Record<Module, string>): Promise<void> {
  const { rows } = await server.query(from.inventory, "SELECT id, name, ean, active, salepriceminor, currency, version, updatedat FROM app.product");
  await server.query(from.sales, `INSERT INTO app.product (id, name, ean, active, salepriceminor, currency, version, updatedat)
    SELECT id, name, ean, active, salepriceminor, currency, version, updatedat FROM jsonb_populate_recordset(NULL::app.product, $1::jsonb)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, salepriceminor = excluded.salepriceminor, version = excluded.version`, [JSON.stringify(rows)]);
}

async function eventually(what: string, check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting until ${what}`);
}

const stockOf = async (on: ApiProcess, productId: string) => Number((await on.call("GET", `/inventory/products/${productId}`)).product.stockQuantity);
/** Anything unexpected in the server log. Without replication the health check fails, and refused requests (4xx) are part of the tests. */
const problems = (on: ApiProcess) => on.logged("error", "warn")
  .filter((entry) => entry.message !== "Health check failed" && !(entry.message === "Request rejected" && Number(entry.statusCode) < 500));

async function order(on: ApiProcess, ean: string, quantity: number, key: string) {
  const { cart } = await on.call("POST", "/sales/carts", {});
  await on.call("POST", `/sales/carts/${cart.id}/items`, { ean, quantity });
  return (await on.call("POST", "/sales/orders", { cartId: cart.id, customerId: "walk-in" }, key)).order;
}

/** Uses every kind of write the API makes, so that a missing privilege or column shows up. */
async function exerciseApi(on: ApiProcess, from: Record<Module, string>): Promise<void> {
  await on.signIn("admin1", "pass123");

  const { product } = await on.call("POST", "/inventory/products", { name: "Setup test tea", ean: "4006381333962", buyInPriceMinor: 100, salePriceMinor: 200, currency: "EUR" });
  const duplicate = await on.send("POST", "/inventory/products", { name: "Again", ean: "4006381333962", buyInPriceMinor: 1, salePriceMinor: 2, currency: "EUR" });
  assert.equal(duplicate.status, 409, "a duplicate EAN is recognised by its constraint name");
  const path = `/inventory/products/${product.id}`;
  await on.call("PATCH", path, { name: "Setup test green tea" });
  await on.call("PUT", `${path}/pricing`, { buyInPriceMinor: 100, salePriceMinor: 250, currency: "EUR" });
  await on.call("PUT", `${path}/reorder-level`, { minimumQuantity: 3 });
  const { location } = await on.call("POST", "/inventory/locations", { code: "SETUP-1", name: "Test shelf" });
  await on.call("PATCH", `/inventory/locations/${location.id}`, { name: "Test shelf 1" });
  await on.call("PUT", `${path}/locations/${location.id}`);
  await on.call("DELETE", `${path}/locations/${location.id}`);
  const { supplier } = await on.call("POST", "/inventory/suppliers", { name: "Setup supplier" });
  await on.call("PATCH", `/inventory/suppliers/${supplier.id}`, { contact: "Someone" });
  await on.call("PUT", `${path}/suppliers/${supplier.id}`, {});

  await on.call("POST", `${path}/stock-adjustments`, { delta: 20, reason: "correction" }, "setup-adjust");
  await on.call("POST", `${path}/stock-adjustments`, { delta: 20, reason: "correction" }, "setup-adjust");
  assert.equal(await stockOf(on, product.id), 20, "a repeated adjustment counts once");
  const supplyOrder = async () => (await on.call("POST", "/inventory/supply-orders", { supplierId: supplier.id, items: [{ productId: product.id, orderedQuantity: 5 }] })).order;
  const received = await supplyOrder();
  await on.call("POST", `/inventory/supply-orders/${received.id}/submit`);
  await on.call("POST", "/inventory/deliveries/receipts", {
    supplierId: supplier.id, supplyOrderId: received.id, supplierDeliveryReference: "SETUP-D1", items: [{ ean: product.ean, quantity: 5 }],
  }, "setup-delivery");
  await on.call("POST", `/inventory/supply-orders/${(await supplyOrder()).id}/cancel`, { reason: "Not needed" });
  assert.equal(await stockOf(on, product.id), 25);

  await copyCatalog(from);
  const cash = await order(on, product.ean, 2, "setup-cash");
  assert.equal(cash.totalMinor, 500);
  const paid = await on.call("POST", `/sales/orders/${cash.id}/payments/cash/confirm`, { amountReceivedMinor: 1000 }, "setup-pay-cash");
  assert.equal(paid.payment.changeMinor, 500);
  const card = await order(on, product.ean, 1, "setup-card");
  const { payment } = await on.call("POST", `/sales/orders/${card.id}/payments/card`, {}, "setup-pay-card");
  await on.call("POST", `/sales/dev/card-payments/${payment.id}/outcome`, { status: "succeeded" });
  const unpaid = await order(on, product.ean, 3, "setup-unpaid");
  await on.call("POST", `/sales/orders/${unpaid.id}/cancel`);
  assert.equal(await stockOf(on, product.id), 22, "both paid sales are deducted, the cancelled one is not");
  assert.equal((await on.call("GET", `/sales/orders/${cash.id}/receipt`)).receipt.totalMinor, 500);
  assert.equal((await server.query(from.sales, "SELECT count(*)::int AS n FROM app.salesoutbox WHERE status <> 'delivered'")).rows[0]!.n, 0);

  const created = await on.call("POST", "/employees/employees", {
    firstName: "Setup", lastName: "Tester", email: "setup@example.test", username: "setup1", password: "long-enough", role: "cashier",
  });
  const admin = on.cookie;
  await on.signIn("setup1", "long-enough");
  await on.call("GET", "/sales/products");
  const cashier = on.cookie;
  on.cookie = admin;
  await on.call("PATCH", `/employees/employees/${created.employeeId}`, { role: "warehouse_employee" });
  await on.call("PATCH", `/employees/employees/${created.employeeId}`, { active: false });
  on.cookie = cashier;
  assert.equal((await on.send("GET", "/employees/session")).status, 401, "a disabled account is signed out");
  on.cookie = admin;

  // Inventory and Sales events are recorded after the response, so the last ones may take a moment.
  const wanted = ["LOGIN_SUCCESS", "CREATE_EMPLOYEE", "post stock-adjustments", "post deliveries", "CREATE_ORDER", "CONFIRM_CASH_PAYMENT", "CANCEL_ORDER"];
  await eventually("the audit log holds every kind of event", async () => {
    const actions = new Set((await on.call("GET", "/employees/audit-logs")).map((entry: { action: string }) => entry.action));
    return wanted.every((action) => actions.has(action));
  });
  await on.call("POST", "/employees/logout");
  assert.deepEqual(problems(on), [], "the server logged no errors or warnings");
}

test("the API works with its limited logins", { skip }, async () => {
  assert.equal((await server.query(databases.sales, "SELECT count(*)::int AS n FROM app.receipt")).rows[0]!.n, 2, "the demo sales were seeded");
  await exerciseApi(api, databases);
  const health = await api.send("GET", "/health");
  assert.deepEqual((await health.json() as { data: { checks: unknown } }).data.checks, {
    employeesDatabase: "ok", inventoryDatabase: "ok", salesDatabase: "ok", catalogReplication: "failing",
  });
});

test("the limited logins cannot change the catalog in Sales, history, or the schema", { skip }, async () => {
  const refused: Record<Module, readonly string[]> = {
    employees: ["UPDATE app.auditrecord SET outcome = 'x'", "DELETE FROM app.auditrecord", "UPDATE app.useraccount SET passwordhash = 'x'", "DELETE FROM app.employee"],
    inventory: ["UPDATE app.stockmovement SET delta = 1", "DELETE FROM app.stockmovement", "UPDATE app.deliveryreceipt SET note = 'x'", "DELETE FROM app.product"],
    sales: ["INSERT INTO app.product SELECT * FROM app.product", "UPDATE app.product SET salepriceminor = 1", "DELETE FROM app.product", "TRUNCATE app.product",
      "UPDATE app.receipt SET totalminor = 0", "DELETE FROM app.customerorder"],
  };
  for (const module of MODULES) {
    const client = new pg.Client({ connectionString: logins[module] });
    await client.connect();
    try {
      for (const sql of [...refused[module], "CREATE TABLE app.extra (id INT)", "CREATE ROLE extra"]) {
        await assert.rejects(client.query(sql), { code: "42501" }, `${module}: ${sql}`);
      }
    } finally {
      await client.end();
    }
  }
});

test("a sale paid while Inventory is down is deducted exactly once after a crash and restart", { skip }, async () => {
  await api.signIn("admin1", "pass123");
  const { cookie } = api;
  const ean = "4006381333931";
  const { product } = await api.call("GET", `/inventory/products/by-ean/${ean}`);
  const { cart: openCart } = await api.call("POST", "/sales/carts", {});
  const inStock = Number(product.stockQuantity);

  await inventoryLink.close();
  const sale = await order(api, ean, 3, "outage-order");
  await api.call("POST", `/sales/orders/${sale.id}/payments/cash/confirm`, { amountReceivedMinor: 5000 }, "outage-pay");
  const outbox = async () => (await server.query(databases.sales, "SELECT status, attempts FROM app.salesoutbox WHERE orderid = $1", [sale.id])).rows[0]!;
  await eventually("a delivery to Inventory has failed", async () => { const row = await outbox(); return row.status === "pending" && row.attempts > 0; });
  await api.stop();

  const deductions = async () => (await server.query(databases.inventory, "SELECT delta::int FROM app.stockmovement WHERE referenceid = $1", [sale.id])).rows;
  assert.deepEqual(await deductions(), []);
  await inventoryLink.open();
  api = await startApi({ ...logins, inventory: inventoryLink.url });
  await eventually("the sale is delivered", async () => (await outbox()).status === "delivered");
  assert.deepEqual(await deductions(), [{ delta: -3 }]);
  api.cookie = cookie;
  assert.equal(await stockOf(api, product.id), inStock - 3, "the session also survived the restart");
  await api.call("GET", `/sales/carts/${openCart.id}`);

  // A crash after Inventory applied the sale but before Sales noted it: the event is sent again.
  await api.stop();
  await server.query(databases.sales, "UPDATE app.salesoutbox SET status = 'in_flight', leaseuntil = now() - interval '1 second', deliveredat = NULL WHERE orderid = $1", [sale.id]);
  api = await startApi({ ...logins, inventory: inventoryLink.url });
  await eventually("the repeated event is delivered", async () => (await outbox()).status === "delivered");
  assert.deepEqual(await deductions(), [{ delta: -3 }]);
  assert.deepEqual(problems(api), []);
});

test("the API works on databases upgraded from the original schema", { skip }, async () => {
  const upgraded = {} as Record<Module, string>;
  for (const module of MODULES) {
    upgraded[module] = await server.createDatabase(`upgraded_${module}`);
    await server.runFile(upgraded[module], resolve(LEGACY_SCHEMAS, "original.sql"));
    for (const name of migrations(module)) await server.runFile(upgraded[module], migrationFile(module, name));
  }
  // The same roles, now with passwords for these databases: the first server is no longer needed.
  await api.stop();
  await exerciseApi(await startApi(await server.setUpLogins(upgraded)), upgraded);
});
