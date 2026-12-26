/**
 * Business rules for who may do what: role → permission grants, account status,
 * password handling, and the Employees HTTP rules for login and account creation.
 * In-memory only; no PostgreSQL needed.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadConfig } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { authenticate } from "../src/http/middleware/authenticate.js";
import { requirePermissions, requireRoles } from "../src/http/middleware/authorize.js";
import { createEmployeesRouter, resolveEmployeeAuthorization } from "../src/modules/employees/index.js";
import { employeePermissions } from "../src/modules/employees/permissions.js";
import { hashDemoPassword, ScryptPasswordHasher } from "../src/modules/employees/application/password-hasher.js";
import { LoginLimiter } from "../src/modules/employees/application/login-limiter.js";
import type { EmployeeLoginRecord } from "../src/modules/employees/application/ports.js";
import { InMemoryEmployeeRepository } from "../src/modules/employees/infrastructure/memory/employee.repository.js";
import { inventoryPermissions } from "../src/modules/inventory/inventory-permissions.js";
import { salesPermissions } from "../src/modules/sales/permissions.js";
import { SessionService } from "../src/shared/auth/session-service.js";
import type { EmployeeRole } from "../src/shared/types/identifiers.js";
import type { ModuleContext } from "../src/modules/module-context.js";
import { FakeLogger } from "../test-support/fake-logger.js";
import { FakeSessionStore } from "../test-support/fake-session-store.js";

const allSales = Object.values(salesPermissions);
const allInventory = Object.values(inventoryPermissions);
const allEmployees = Object.values(employeePermissions);

function account(employeeId: number, username: string, role: EmployeeRole, overrides: Partial<EmployeeLoginRecord> = {}): EmployeeLoginRecord {
  return {
    employeeId,
    userId: `employee-${employeeId}`,
    username,
    email: `${username}@example.test`,
    passwordHash: hashDemoPassword("pass123"),
    role,
    firstName: "Test",
    lastName: username,
    accountActive: true,
    employeeActive: true,
    ...overrides,
  };
}

const seed: EmployeeLoginRecord[] = [
  account(1, "admin1", "database_administrator"),
  account(2, "manager1", "sales_manager"),
  account(3, "warehouse1", "warehouse_employee"),
  account(4, "cashier1", "cashier"),
  account(5, "support1", "customer_support"),
  account(6, "locked-account", "cashier", { accountActive: false }),
  account(7, "former-employee", "cashier", { employeeActive: false }),
];

// ---------------------------------------------------------------- role → permission grants

test("each role gets exactly the permissions of its job", async () => {
  const repository = new InMemoryEmployeeRepository(seed);
  const grants = async (userId: string) => new Set((await resolveEmployeeAuthorization(userId, repository))?.permissions);

  const admin = await grants("employee-1");
  for (const permission of [...allEmployees, ...allInventory, ...allSales]) assert(admin.has(permission), `admin should have ${permission}`);

  const manager = await grants("employee-2");
  for (const permission of allSales) assert(manager.has(permission), `manager should have ${permission}`);
  assert(manager.has(employeePermissions.employeeRead));
  assert(manager.has(employeePermissions.employeeManage));
  assert(!manager.has(employeePermissions.auditRead), "only administrators read the audit log");

  // Design Table 2: warehouse employees have no customer data access, product and supplier data WR.
  const warehouse = await grants("employee-3");
  assert.deepEqual([...warehouse].sort(), [...allInventory].sort());
  for (const permission of allSales) assert(!warehouse.has(permission), `warehouse should not have ${permission}`);

  // Design Table 2: cashiers have no customer or supplier data access.
  const cashier = await grants("employee-4");
  assert.deepEqual([...cashier].sort(), [...allSales].sort());
  assert(!cashier.has(inventoryPermissions.suppliersManage));
  assert(!cashier.has(employeePermissions.employeeRead));
});

// Part 1 design, Table 2 (access rights per role).

test("a sales manager can read and change product data and read supplier data (design Table 2)", async () => {
  const repository = new InMemoryEmployeeRepository(seed);
  const manager = new Set((await resolveEmployeeAuthorization("employee-2", repository))?.permissions);
  assert(manager.has(inventoryPermissions.productsRead));
  assert(manager.has(inventoryPermissions.productsManage));
  assert(manager.has(inventoryPermissions.pricesManage));
  assert(manager.has(inventoryPermissions.suppliersRead));
  assert(!manager.has(inventoryPermissions.suppliersManage), "supplier data is read-only for managers");
  for (const permission of [inventoryPermissions.stockAdjust, inventoryPermissions.ordersManage, inventoryPermissions.receivingProcess]) assert(!manager.has(permission));
});

test("customer support can read orders, receipts, products and suppliers, but change nothing", async () => {
  const repository = new InMemoryEmployeeRepository(seed);
  const support = new Set((await resolveEmployeeAuthorization("employee-5", repository))?.permissions);
  assert.deepEqual([...support].sort(), [
    salesPermissions.productRead, salesPermissions.orderRead, salesPermissions.receiptRead, inventoryPermissions.productsRead, inventoryPermissions.suppliersRead,
  ].sort());
});

test("the authorization carries the employee's role and employee ID", async () => {
  const repository = new InMemoryEmployeeRepository(seed);
  const cashier = await resolveEmployeeAuthorization("employee-4", repository);
  assert.deepEqual(cashier?.roles, ["cashier"]);
  assert.equal(cashier?.employeeId, "4");
  assert.equal(cashier?.userId, "employee-4");
});

test("locked accounts, former employees, and unknown users get no authorization", async () => {
  const repository = new InMemoryEmployeeRepository(seed);
  assert.equal(await resolveEmployeeAuthorization("employee-6", repository), null);
  assert.equal(await resolveEmployeeAuthorization("employee-7", repository), null);
  assert.equal(await resolveEmployeeAuthorization("employee-999", repository), null);
});

// ---------------------------------------------------------------- passwords

test("passwords are salted and verified without storing the plain text", async () => {
  const hasher = new ScryptPasswordHasher();
  const first = await hasher.hash("correct horse");
  const second = await hasher.hash("correct horse");
  assert.notEqual(first, second, "each hash uses a fresh salt");
  assert(!first.includes("correct horse"));
  assert.equal(await hasher.verify("correct horse", first), true);
  assert.equal(await hasher.verify("correct horse", second), true);
  assert.equal(await hasher.verify("wrong horse", first), false);
  assert.equal(await hasher.verify("", first), false);
});

test("malformed or foreign password hashes never verify", async () => {
  const hasher = new ScryptPasswordHasher();
  const valid = await hasher.hash("pass123");
  const [, salt, digest] = valid.split("$");
  assert.equal(await hasher.verify("pass123", ""), false);
  assert.equal(await hasher.verify("pass123", "pass123"), false, "a plain-text password is not a hash");
  assert.equal(await hasher.verify("pass123", `bcrypt$${salt}$${digest}`), false, "unknown scheme");
  assert.equal(await hasher.verify("pass123", `scrypt-v1$${salt}`), false, "missing digest");
  assert.equal(await hasher.verify("pass123", `${valid}$extra`), false, "extra field");
  assert.equal(await hasher.verify("pass123", `scrypt-v1$${salt}$${digest!.slice(4)}`), false, "truncated digest");
});

// ---------------------------------------------------------------- Employees HTTP rules

async function withEmployeesApp(
  run: (app: { baseUrl: string; repository: InMemoryEmployeeRepository; cookieFor(userId: string): Promise<string> }) => Promise<void>,
  options: { environment?: "development" | "test"; demoMode?: boolean } = {},
) {
  const previousDemoMode = process.env.EMPLOYEES_DEMO_MODE;
  if (options.demoMode ?? true) process.env.EMPLOYEES_DEMO_MODE = "true";
  else delete process.env.EMPLOYEES_DEMO_MODE;
  const config = loadConfig({ NODE_ENV: options.environment ?? "development", SESSION_SECRET: "access-control-test-secret" });
  const logger = new FakeLogger();
  const repository = new InMemoryEmployeeRepository(seed);
  const sessions = new SessionService(new FakeSessionStore(), { resolveUser: (userId) => resolveEmployeeAuthorization(userId, repository) }, config);
  const context: ModuleContext = {
    config,
    logger,
    sessions,
    authenticate: authenticate(config, sessions, logger),
    requireRoles: (roles) => requireRoles(roles, logger),
    requirePermissions: (permissions) => requirePermissions(permissions, logger),
  };
  const router = createEmployeesRouter(context, { employees: repository, audit: repository, passwords: new ScryptPasswordHasher() });
  const server = createServer(createApp({ config, logger, modules: { employees: router } }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  try {
    await run({
      baseUrl: `http://127.0.0.1:${address.port}`,
      repository,
      async cookieFor(userId) {
        const credentials = await sessions.createForVerifiedUser(userId);
        return `${config.session.cookieName}=${credentials.cookieToken}`;
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (previousDemoMode === undefined) delete process.env.EMPLOYEES_DEMO_MODE;
    else process.env.EMPLOYEES_DEMO_MODE = previousDemoMode;
  }
}

const postJson = (url: string, body: unknown, cookie?: string) => fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
});

test("login rejects wrong passwords, unknown users, and inactive accounts, and audits each failure", async () => {
  await withEmployeesApp(async ({ baseUrl, repository }) => {
    const attempts = [
      { username: "cashier1", password: "wrong-password" },
      { username: "nobody", password: "pass123" },
      { username: "locked-account", password: "pass123" },
      { username: "former-employee", password: "pass123" },
    ];
    for (const attempt of attempts) {
      const response = await postJson(`${baseUrl}/api/employees/login`, attempt);
      assert.equal(response.status, 401, `${attempt.username} should be refused`);
      assert.equal(response.headers.get("set-cookie"), null, "a failed login sets no session cookie");
      const body = await response.json() as { error: { code: string; message: string } };
      assert.equal(body.error.code, "INVALID_CREDENTIALS");
      assert.equal(body.error.message, "Invalid username or password.", "the reason is not revealed");
    }
    const audit = await repository.listRecent(10);
    assert.equal(audit.filter((event) => event.action === "LOGIN_FAILED" && !event.success).length, attempts.length);
  });
});

test("the eleventh sign-in after ten failures is refused, even with the right password", async () => {
  await withEmployeesApp(async ({ baseUrl, repository }) => {
    const url = `${baseUrl}/api/employees/login`;
    for (const username of ["cashier1", "nobody"]) {
      // Sent together: parallel guesses must not get past the limit either.
      const statuses = await Promise.all(Array.from({ length: 12 }, async (_, index) =>
        (await postJson(url, { username: index % 2 ? username : username.toUpperCase(), password: "wrong" })).status));
      assert.equal(statuses.filter((status) => status === 401).length, 10, username);
      assert.equal(statuses.filter((status) => status === 429).length, 2, "unknown usernames are limited the same way");
    }
    const blocked = await postJson(url, { username: "cashier1", password: "pass123" });
    assert.equal(blocked.status, 429);
    assert(Number(blocked.headers.get("retry-after")) > 0);
    assert.equal(((await blocked.json()) as { error: { code: string } }).error.code, "TOO_MANY_ATTEMPTS");
    assert.equal((await postJson(url, { username: "manager1", password: "pass123" })).status, 200, "other accounts are unaffected");

    repository.findLoginByUsername = async () => { throw new Error("database unavailable"); };
    for (let attempt = 0; attempt < 11; attempt += 1) assert.equal((await postJson(url, { username: "admin1", password: "pass123" })).status, 500);
  });
});

test("a successful sign-in clears the failures, and the limit ends after 15 minutes", () => {
  let time = 0;
  const limiter = new LoginLimiter(() => time);
  for (let attempt = 0; attempt < 9; attempt += 1) assert.equal(limiter.begin("ada"), 0);
  limiter.succeeded("ada");
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal(limiter.begin("ada"), 0);
  assert.equal(limiter.begin("ada"), 900);
  time = 15 * 60_000 - 1;
  assert.equal(limiter.begin("ada"), 1);
  time += 1;
  assert.equal(limiter.begin("ada"), 0);
});

test("successful login audits the user and the username match ignores case", async () => {
  await withEmployeesApp(async ({ baseUrl, repository }) => {
    const response = await postJson(`${baseUrl}/api/employees/login`, { username: "CASHIER1", password: "pass123" });
    assert.equal(response.status, 200);
    assert(response.headers.get("set-cookie"));
    const [latest] = await repository.listRecent(1);
    assert.equal(latest?.action, "LOGIN_SUCCESS");
    assert.equal(latest?.actorUserId, "employee-4");
  });
});

test("login requires a username and password, and is disabled outside demo mode", async () => {
  await withEmployeesApp(async ({ baseUrl }) => {
    assert.equal((await postJson(`${baseUrl}/api/employees/login`, { username: "cashier1" })).status, 400);
    assert.equal((await postJson(`${baseUrl}/api/employees/login`, { username: 1, password: "pass123" })).status, 400);
  });
  await withEmployeesApp(async ({ baseUrl }) => {
    assert.equal((await postJson(`${baseUrl}/api/employees/login`, { username: "cashier1", password: "pass123" })).status, 404);
  }, { demoMode: false });
});

test("only roles with account management can list and create employees", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor }) => {
    const newEmployee = { firstName: "New", lastName: "Hire", email: "new.hire@example.test", username: "new-hire", password: "long-enough", role: "Cashier" };
    assert.equal((await fetch(`${baseUrl}/api/employees/employees`)).status, 401);
    assert.equal((await postJson(`${baseUrl}/api/employees/employees`, newEmployee)).status, 401);
    for (const userId of ["employee-3", "employee-4", "employee-5"]) {
      const cookie = await cookieFor(userId);
      assert.equal((await fetch(`${baseUrl}/api/employees/employees`, { headers: { Cookie: cookie } })).status, 403, `${userId} may not list`);
      assert.equal((await postJson(`${baseUrl}/api/employees/employees`, newEmployee, cookie)).status, 403, `${userId} may not create`);
    }
    const manager = await cookieFor("employee-2");
    assert.equal((await fetch(`${baseUrl}/api/employees/employees`, { headers: { Cookie: manager } })).status, 200);
    assert.equal((await postJson(`${baseUrl}/api/employees/employees`, newEmployee, manager)).status, 201);
  });
});

test("employee creation validates details and rejects duplicate usernames and emails", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor, repository }) => {
    const admin = await cookieFor("employee-1");
    const url = `${baseUrl}/api/employees/employees`;
    const valid = { firstName: "New", lastName: "Hire", email: "new.hire@example.test", username: "new-hire", password: "long-enough", role: "Warehouse employee" };
    const invalid = [
      { ...valid, password: "short" },
      { ...valid, role: "CEO" },
      { ...valid, firstName: "   " },
      { ...valid, email: undefined },
      { ...valid, password: 12345678 },
    ];
    for (const body of invalid) assert.equal((await postJson(url, body, admin)).status, 400, JSON.stringify(body));

    const created = await postJson(url, valid, admin);
    assert.equal(created.status, 201);
    const { data } = await created.json() as { data: { userId: string } };
    assert.deepEqual((await resolveEmployeeAuthorization(data.userId, repository))?.roles, ["warehouse_employee"]);
    assert.equal((await postJson(url, { ...valid, email: "other@example.test", username: "NEW-HIRE" }, admin)).status, 409);
    assert.equal((await postJson(url, { ...valid, username: "other", email: "NEW.HIRE@example.test" }, admin)).status, 409);

    const login = await postJson(`${baseUrl}/api/employees/login`, { username: "new-hire", password: "long-enough" });
    assert.equal(login.status, 200, "the new employee can log in with the chosen password");
  });
});

test("only administrators can read the audit log", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor }) => {
    for (const userId of ["employee-2", "employee-3", "employee-4", "employee-5"]) {
      const response = await fetch(`${baseUrl}/api/employees/audit-logs`, { headers: { Cookie: await cookieFor(userId) } });
      assert.equal(response.status, 403, `${userId} may not read the audit log`);
    }
    await postJson(`${baseUrl}/api/employees/login`, { username: "cashier1", password: "bad" });
    const response = await fetch(`${baseUrl}/api/employees/audit-logs`, { headers: { Cookie: await cookieFor("employee-1") } });
    assert.equal(response.status, 200);
    const body = await response.json() as { data: Array<{ action: string; username?: string }> };
    assert.equal(body.data[0]?.action, "LOGIN_FAILED");
    assert.equal(body.data[0]?.username, "cashier1");
  });
});

test("a sales manager cannot create an administrator account", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor }) => {
    const response = await postJson(`${baseUrl}/api/employees/employees`, {
      firstName: "Sneaky", lastName: "Admin", email: "sneaky@example.test", username: "sneaky", password: "long-enough", role: "Database Administrator",
    }, await cookieFor("employee-2"));
    assert.equal(response.status, 403);
  });
});

// ---------------------------------------------------------------- account changes

const patchJson = (baseUrl: string, employeeId: number | string, body: unknown, cookie?: string) => fetch(`${baseUrl}/api/employees/employees/${employeeId}`, {
  method: "PATCH", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body),
});

test("a disabled account loses access on its next request, and can be enabled again", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor, repository }) => {
    const manager = await cookieFor("employee-2");
    const cashier = await cookieFor("employee-4");
    const session = async (cookie: string) => (await fetch(`${baseUrl}/api/employees/session`, { headers: { Cookie: cookie } })).status;
    assert.equal(await session(cashier), 200);

    const disabled = await patchJson(baseUrl, 4, { active: false }, manager);
    assert.equal(disabled.status, 200);
    assert.equal(((await disabled.json()) as { data: { employee: { is_active: boolean } } }).data.employee.is_active, false);
    assert.equal(await session(cashier), 401);
    assert.equal((await postJson(`${baseUrl}/api/employees/login`, { username: "cashier1", password: "pass123" })).status, 401);
    assert.equal((await patchJson(baseUrl, 4, { active: false }, manager)).status, 200, "repeating it changes nothing");

    assert.equal((await patchJson(baseUrl, 4, { active: true }, manager)).status, 200);
    assert.equal(await session(cashier), 401, "the old session stays ended");
    assert.equal((await postJson(`${baseUrl}/api/employees/login`, { username: "cashier1", password: "pass123" })).status, 200);

    const changes = (await repository.listRecent(20)).filter((entry) => entry.resourceId === "4");
    assert.deepEqual(changes.map((entry) => [entry.action, entry.username]), [["ENABLE_ACCOUNT", "manager1"], ["DISABLE_ACCOUNT", "manager1"]]);
  });
});

test("a role change applies to the open session and is audited", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor, repository }) => {
    const cashier = await cookieFor("employee-4");
    const list = async () => (await fetch(`${baseUrl}/api/employees/employees`, { headers: { Cookie: cashier } })).status;
    assert.equal(await list(), 403);
    assert.equal((await patchJson(baseUrl, 4, { role: "Sales Manager" }, await cookieFor("employee-1"))).status, 200);
    assert.equal(await list(), 200);
    const [entry] = await repository.listRecent(1);
    assert.deepEqual([entry?.action, entry?.username, entry?.resourceId], ["CHANGE_EMPLOYEE_ROLE", "admin1", "4"]);
  });
});

test("only administrators change administrators or grant that role, and nobody changes their own access", async () => {
  await withEmployeesApp(async ({ baseUrl, cookieFor, repository }) => {
    const admin = await cookieFor("employee-1");
    const manager = await cookieFor("employee-2");
    const refusals: Array<[string | undefined, number | string, unknown, number]> = [
      [undefined, 4, { active: false }, 401],
      [await cookieFor("employee-4"), 3, { active: false }, 403],
      [manager, 1, { active: false }, 403],
      [manager, 1, { role: "Cashier" }, 403],
      [manager, 4, { role: "Database Administrator" }, 403],
      [manager, 4, { role: "database_administrator", active: false }, 403],
      [manager, 2, { role: "Database Administrator" }, 409],
      [manager, 2, { active: false }, 409],
      [admin, 1, { role: "Cashier" }, 409],
      [admin, 1, { active: false }, 409],
      [admin, 7, { active: true }, 409],
      [admin, 999, { active: false }, 404],
      [admin, "x", { active: false }, 404],
      [admin, 4, {}, 422],
      [admin, 4, { role: "CEO" }, 422],
      [admin, 4, { role: "toString" }, 422],
      [admin, 4, { active: "false" }, 422],
    ];
    const before = await repository.listEmployees();
    for (const [cookie, id, body, status] of refusals) assert.equal((await patchJson(baseUrl, id, body, cookie)).status, status, `${id} ${JSON.stringify(body)}`);
    assert.deepEqual(await repository.listEmployees(), before);
    assert.equal((await patchJson(baseUrl, 4, { role: "Database Administrator" }, admin)).status, 200);
    assert.equal((await patchJson(baseUrl, 4, { active: false }, admin)).status, 200, "another administrator remains");
  });
});
