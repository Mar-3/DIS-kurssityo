/**
 * Employees PostgreSQL tests for account changes. Opt-in: they need a disposable database initialized with
 * postgres/init/employees/01-schema.sql, and they EMPTY its employee, account and audit tables before each
 * test. See backend/tests/README.md.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { reviewAccountChange } from "../../src/modules/employees/application/account-rules.js";
import type { AccountChange } from "../../src/modules/employees/application/ports.js";
import { PostgresEmployeeRepository } from "../../src/modules/employees/infrastructure/postgres/employee.repository.js";
import { PostgresDatabase } from "../../src/shared/database/postgres.js";
import type { EmployeeRole } from "../../src/shared/types/identifiers.js";

const url = process.env.EMPLOYEES_TEST_DATABASE_URL;
const skip = url ? false : "set EMPLOYEES_TEST_DATABASE_URL to run PostgreSQL tests";
let db: PostgresDatabase;
let repository: PostgresEmployeeRepository;

before(() => {
  if (!url) return;
  db = new PostgresDatabase({ connectionString: url }, "employees-postgres-test");
  repository = new PostgresEmployeeRepository(db);
});
beforeEach(async () => {
  if (!url) return;
  await db.query("TRUNCATE app.auditrecord, app.useraccount, app.employee RESTART IDENTITY");
  await db.query("INSERT INTO app.role (name) VALUES ('database_administrator'), ('cashier') ON CONFLICT (name) DO NOTHING");
});
after(async () => { if (url) await db.close(); });

const create = async (username: string, role: EmployeeRole) => (await repository.createEmployee({
  username, email: `${username}@example.test`, passwordHash: "x", role, firstName: "Test", lastName: username,
})).employeeId;

const change = (actorId: number, targetId: number, requested: AccountChange) => {
  const actor = { userId: `employee-${actorId}`, employeeId: String(actorId), roles: ["database_administrator" as const], permissions: [] };
  return repository.updateAccount(targetId, requested, (target, others) => reviewAccountChange(actor, "request", requested, target, others));
};

test("an account change is stored with its audit entries, and a refused one leaves nothing", { skip }, async () => {
  const admin = await create("ada", "database_administrator");
  const cashier = await create("cas", "cashier");
  assert.deepEqual(
    (({ role, isActive }) => ({ role, isActive }))((await change(admin, cashier, { role: "database_administrator", active: false }))!),
    { role: "database_administrator", isActive: false },
  );
  assert.equal((await repository.listEmployees()).find(({ employeeId }) => employeeId === cashier)?.isActive, false);
  await assert.rejects(change(admin, admin, { active: false }), /your own/);
  await assert.rejects(change(cashier, admin, { active: false }), /last active administrator/, "a disabled administrator does not count");
  assert.equal(await change(admin, 999, { active: false }), null);
  assert.deepEqual((await repository.listRecent(10)).map((entry) => [entry.action, entry.username, entry.resourceId]).sort(), [
    ["CHANGE_EMPLOYEE_ROLE", "ada", String(cashier)], ["DISABLE_ACCOUNT", "ada", String(cashier)],
  ]);
});

test("administrators removing each other at the same time leave one with access", { skip }, async () => {
  for (let round = 0; round < 10; round += 1) {
    const [first, second] = [await create(`a${round}`, "database_administrator"), await create(`b${round}`, "database_administrator")];
    const results = await Promise.allSettled([change(first, second, { active: false }), change(second, first, { role: "cashier" })]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const administrators = (await repository.listEmployees()).filter(({ role, isActive }) => role === "database_administrator" && isActive);
    assert.equal(administrators.length, 1);
    await db.query("UPDATE app.useraccount SET status = 'disabled'");
  }
});
