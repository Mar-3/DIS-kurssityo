# Backend test conventions

Use the Node.js built-in test runner through `npm run test:server`. Write `*.test.ts` files under this directory and place reusable fakes in `server/test-support`. Tests should compose `createApp` with fake module routers, `FakeLogger`, `FakeSessionStore`, test configuration, and injected user resolvers. Do not require PostgreSQL, the frontend, or external credentials. Keep unit tests for pure middleware/contracts separate from HTTP tests that send requests through the app.

No tests have been added yet; this folder records the shared runner and conventions.
