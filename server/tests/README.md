# Backend test conventions

Use the Node.js built-in test runner through `npm run test:server`. Write `*.test.ts` files under this directory and place reusable fakes in `server/test-support`. Tests should compose `createApp` with fake module routers, `FakeLogger`, `FakeSessionStore`, test configuration, and injected user resolvers. Do not require PostgreSQL, the frontend, or external credentials. Keep unit tests for pure middleware/contracts separate from HTTP tests that send requests through the app.

Sales service and domain unit tests live in `sales-module.test.ts`. They use the in-memory repositories and deterministic clocks/IDs, so they run without PostgreSQL, a frontend, or external services.

Inventory service, domain, event/outbox, receipt composition, and HTTP authorization tests live in `inventory-module.test.ts`. They use the in-memory Inventory repository and fake session/catalog dependencies; durable PostgreSQL behavior is outside their scope.

Database ownership boundary checks live in `database-ownership.test.ts`. They inspect the module initialization SQL, Compose mounts, and gated migration scripts without requiring PostgreSQL. They do not replace live schema, data, sequence, or replication verification.

Employee/shared-auth and cross-module HTTP flows live in `employees-module.test.ts`, including the end-to-end catalog update, checkout, payment, stock deduction, and replay case.
