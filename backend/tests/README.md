# Backend test conventions

Use the Node.js built-in test runner through `npm test` (run in `backend/`). Write `*.test.ts` files under this directory and place reusable fakes in `backend/test-support`. Tests should compose `createApp` with fake module routers, `FakeLogger`, `FakeSessionStore`, test configuration, and injected user resolvers. Do not require PostgreSQL, the frontend, or external credentials. Keep unit tests for pure middleware/contracts separate from HTTP tests that send requests through the app.

Sales service and domain unit tests live in `sales-module.test.ts`. They use the in-memory repositories and deterministic clocks/IDs, so they run without PostgreSQL, a frontend, or external services.

Inventory service, domain, event/outbox, receipt composition, and HTTP authorization tests live in `inventory-module.test.ts`. They use the in-memory Inventory repository and fake session/catalog dependencies; durable PostgreSQL behavior is outside their scope.

Inventory's PostgreSQL adapter has opt-in tests in `postgres/inventory-postgres.test.ts`, run with `npm run test:postgres`. They are skipped unless `INVENTORY_TEST_DATABASE_URL` points at a disposable database initialized with `postgres/init/inventory/01-schema.sql`. **They empty every Inventory table before each test**, so never point them at a database whose data you need. They cover persistence, idempotent retries, the transactional catalog outbox, and concurrent checkouts (no overselling, duplicate events applied once, no deadlocks). A throwaway database:

```sh
# from the repository root
mkdir -p /tmp/inventory-init && cp postgres/init/inventory/01-schema.sql /tmp/inventory-init/
docker run -d --rm --name inventory-pg-test -p 127.0.0.1:55433:5432 -e POSTGRES_USER=un2 -e POSTGRES_PASSWORD=pw2 -e POSTGRES_DB=db2 \
  -e INVENTORY_CATALOG_REPLICATION_USER=inventory_catalog_replicator -e INVENTORY_CATALOG_REPLICATION_PASSWORD=test \
  -v /tmp/inventory-init:/docker-entrypoint-initdb.d:ro postgres:19 -c wal_level=logical
cd backend && INVENTORY_TEST_DATABASE_URL=postgresql://un2:pw2@127.0.0.1:55433/db2 npm run test:postgres
```

The Sales payment transaction and outbox have opt-in tests in `postgres/sales-postgres.test.ts`, run by the same command when `SALES_TEST_DATABASE_URL` points at a disposable database initialized with `postgres/init/sales/01-schema.sql`. **They empty the Sales transaction tables before each test.**

`postgres/session-store.test.ts` needs `EMPLOYEES_TEST_DATABASE_URL`, a disposable database initialized with `postgres/init/employees/01-schema.sql`, and empties `app.session`. `postgres/cart-repository.test.ts` uses `SALES_TEST_DATABASE_URL` and empties the cart and order tables. It checks that carts survive a restart and that two API instances cannot change one cart at the same time.

`postgres/employees-postgres.test.ts` covers account changes, including administrators removing each other at the same time. It runs when `EMPLOYEES_TEST_DATABASE_URL` points at a disposable database initialized with `postgres/init/employees/01-schema.sql`. **It empties the employee, account and audit tables before each test.**

`postgres/database-timeouts.test.ts` checks the adapter's deadlines, including a commit that waits for a missing synchronous standby. It uses `SALES_TEST_DATABASE_URL`, needs a superuser, and changes `synchronous_standby_names` on that server while it runs, so use a throwaway server.

`postgres/database-migrations.test.ts` and `postgres/server-on-postgres.test.ts` test the database setup itself. They need `SETUP_TEST_DATABASE_URL`, a **superuser** URL of a disposable server, and `psql` 15 or newer on the path. They create databases named `setup_test_*` and drop exactly those afterwards. They also run `postgres/roles/setup.sh`, which gives the `*_application` logins of that server new passwords.

- `database-migrations.test.ts` upgrades every earlier schema (`postgres/legacy-schemas/`, copied from git history) with the files it finds in `postgres/migrations`. It compares the result with a fresh database, runs the files twice, and checks that rows, IDs and identity sequences survive and that guarded migrations stop on bad data. A new migration is covered automatically, but it must have the same effect as the change in `postgres/init`.
- `server-on-postgres.test.ts` starts the real server with the limited logins, on fresh and on upgraded databases, and uses every kind of write. It also kills the server during an Inventory outage and checks that the paid sale is deducted exactly once. A new kind of write belongs in `exerciseApi`, so that a missing privilege is noticed.

```sh
# from backend/, with the throwaway server above
SETUP_TEST_DATABASE_URL=postgresql://un2:pw2@127.0.0.1:55433/postgres npm run test:postgres
```

Logical replication between two servers, and the streaming standbys, are not covered by automated tests.

Database ownership boundary checks live in `database-ownership.test.ts`. They inspect the module initialization SQL, Compose mounts, and gated migration scripts without requiring PostgreSQL. They do not replace live schema, data, sequence, or replication verification.

Employee/shared-auth and cross-module HTTP flows live in `employees-module.test.ts`, including the end-to-end catalog update, checkout, payment, stock deduction, and replay case.

Business rule tests:

- `access-control.test.ts`: which permissions each role gets, that locked accounts and former employees get none, password hashing, login failures and their audit entries, the limit of 10 failed sign-ins per username in 15 minutes, who may create employees and read the audit log, validation of new employees, and who may change roles and disable accounts.
- `sale-flow-rules.test.ts`: cart locking and expiry, checkout refusing inactive or repriced products, per-employee idempotency, one payment per order, declined and approved cards, and the Sales module wired to the real Inventory consumer (stock deducted once per sale, retries safe, reorder list updated, short sales refused without partial deductions).
- `stock-rules.test.ts`: how Inventory applies a completed sale: all-or-nothing, duplicate lines summed, malformed events rejected, retry after restocking, and the stock movement audit trail.

Tests marked `todo` describe known gaps in the code. They run and report, but do not fail the suite. Remove the `todo` option once the gap is fixed.

CI runs every test in `postgres/` against `postgres:19` in the "PostgreSQL tests" job (`.github/workflows/tests.yml`).
