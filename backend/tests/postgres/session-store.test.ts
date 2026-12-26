/** PostgreSQL session storage. Opt-in: needs EMPLOYEES_TEST_DATABASE_URL, and EMPTIES app.session. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PostgresSessionStore } from "../../src/shared/auth/postgres-session-store.js";
import { SessionService } from "../../src/shared/auth/session-service.js";
import { PostgresDatabase } from "../../src/shared/database/postgres.js";
import { createTestConfig } from "../../test-support/test-config.js";

const url = process.env.EMPLOYEES_TEST_DATABASE_URL;
const skip = url ? false : "set EMPLOYEES_TEST_DATABASE_URL to run PostgreSQL tests";
let db: PostgresDatabase;

before(() => { if (url) db = new PostgresDatabase({ connectionString: url }, "session-store-test"); });
beforeEach(async () => { if (url) await db.query("TRUNCATE app.session"); });
after(async () => { if (url) await db.close(); });

/** A new service with a new store, as after an API restart. */
const service = (secret = "a-stable-secret") => new SessionService(
  new PostgresSessionStore(db),
  { resolveUser: async (userId) => userId === "disabled" ? null : { userId, employeeId: "4", roles: ["cashier"], permissions: [] } },
  createTestConfig({ SESSION_SECRET: secret }),
);
const rows = async () => (await db.query("SELECT * FROM app.session")).rows;

test("a session survives a restart, and its token is not stored", { skip }, async () => {
  const { cookieToken, expiresAt } = await service().createForVerifiedUser("employee-4");
  const resolved = await service().resolve(cookieToken);
  assert.equal(resolved?.user.userId, "employee-4");
  assert.equal(resolved?.session.expiresAt.getTime(), expiresAt.getTime());
  assert.equal(JSON.stringify(await rows()).includes(cookieToken), false);
  assert.equal(await service("another-secret").resolve(cookieToken), null);
});

test("signing in again, signing out, and disabling the account end the session", { skip }, async () => {
  const first = await service().createForVerifiedUser("employee-4");
  const second = await service().createForVerifiedUser("employee-4", first.cookieToken);
  assert.equal(await service().resolve(first.cookieToken), null);
  assert.ok(await service().resolve(second.cookieToken));
  await service().destroy(second.cookieToken);
  assert.equal(await service().resolve(second.cookieToken), null);

  const disabled = await service().createForVerifiedUser("disabled");
  assert.equal(await service().resolve(disabled.cookieToken), null);
  assert.equal((await rows()).length, 0);
});

test("expired sessions are refused and removed at the next sign-in", { skip }, async () => {
  const { cookieToken } = await service().createForVerifiedUser("employee-4");
  await db.query("UPDATE app.session SET expiresat = now() - interval '1 second'");
  assert.equal(await service().resolve(cookieToken), null);
  await Promise.all(Array.from({ length: 5 }, () => service().createForVerifiedUser("employee-5")));
  assert.deepEqual((await rows()).map((row) => row.userid), Array.from({ length: 5 }, () => "employee-5"));
});
