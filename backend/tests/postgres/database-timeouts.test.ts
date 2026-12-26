/**
 * Deadlines of the shared PostgreSQL adapter. Opt-in: needs SALES_TEST_DATABASE_URL for a disposable
 * database and a superuser, because it makes the server wait for a standby that does not exist.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PostgresDatabase } from "../../src/shared/database/postgres.js";
import { DependencyUnavailableError } from "../../src/shared/errors/app-error.js";

const url = process.env.SALES_TEST_DATABASE_URL;
const skip = url ? false : "set SALES_TEST_DATABASE_URL to run PostgreSQL tests";
let admin: PostgresDatabase;
let db: PostgresDatabase;

before(async () => {
  if (!url) return;
  admin = new PostgresDatabase({ connectionString: url }, "timeouts-test-admin");
  db = new PostgresDatabase({ connectionString: url }, "timeouts-test", { statementMs: 400, lockMs: 200, replyMs: 800 });
  await admin.query("DROP TABLE IF EXISTS public.timeouttest");
  await admin.query("CREATE TABLE public.timeouttest (id INT PRIMARY KEY, value INT NOT NULL)");
  await admin.query("INSERT INTO public.timeouttest VALUES (1, 0)");
});

after(async () => {
  if (!url) return;
  await setStandby("");
  await admin.query("DROP TABLE public.timeouttest");
  await Promise.all([db.close(), admin.close()]);
});

async function setStandby(name: string): Promise<void> {
  await admin.query(`ALTER SYSTEM SET synchronous_standby_names = '${name}'`);
  await admin.query("SELECT pg_reload_conf()");
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const waitingForStandby = async () =>
  Number((await admin.query("SELECT count(*) AS n FROM pg_stat_activity WHERE application_name = 'timeouts-test' AND wait_event = 'SyncRep'")).rows[0]!.n);

test("a slow statement is stopped", { skip }, async () => {
  await assert.rejects(db.query("SELECT pg_sleep(5)"), DependencyUnavailableError);
  assert.equal((await db.query("SELECT 1 AS one")).rows[0]!.one, 1);
});

test("a statement does not wait long for another transaction's lock", { skip }, async () => {
  await admin.transaction(async (client) => {
    await client.query("SELECT * FROM public.timeouttest WHERE id = 1 FOR UPDATE");
    await assert.rejects(db.query("UPDATE public.timeouttest SET value = 9 WHERE id = 1"), DependencyUnavailableError);
  });
});

test("writes fail in time during a standby outage and leave no locks or stuck connections", { skip }, async () => {
  await setStandby("missing_standby");
  try {
    const started = Date.now();
    // More writers than pool connections, so a leaked connection would block the later ones.
    const writes = Array.from({ length: 12 }, (_, index) => index % 2 === 0
      ? db.query("INSERT INTO public.timeouttest VALUES ($1, 0)", [100 + index])
      : db.transaction((client) => client.query("INSERT INTO public.timeouttest VALUES ($1, 0)", [100 + index])));
    for (const result of await Promise.allSettled(writes)) {
      assert.equal(result.status, "rejected");
      assert.ok(result.status === "rejected" && result.reason instanceof DependencyUnavailableError);
    }
    assert.ok(Date.now() - started < 4_000);
    assert.equal((await db.query("SELECT 1 AS one")).rows[0]!.one, 1, "reads keep working");
    for (let attempt = 0; attempt < 20 && await waitingForStandby() > 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await waitingForStandby(), 0);
  } finally {
    await setStandby("");
  }
  await db.query("UPDATE public.timeouttest SET value = 1 WHERE id = 1");
});
