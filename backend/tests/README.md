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

Database ownership boundary checks live in `database-ownership.test.ts`. They inspect the module initialization SQL, Compose mounts, and gated migration scripts without requiring PostgreSQL. They do not replace live schema, data, sequence, or replication verification.

Employee/shared-auth and cross-module HTTP flows live in `employees-module.test.ts`, including the end-to-end catalog update, checkout, payment, stock deduction, and replay case.
