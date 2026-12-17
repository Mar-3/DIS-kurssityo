# DIS Course Project

A React frontend, Vite development server, and TypeScript/Express backend in one repository. The backend is a modular monolith; the frontend calls REST APIs and does not connect to databases.

## Getting started

Install the dependencies and start both development servers:

```bash
npm install
npm run dev
```

The frontend is available at [http://localhost:5173](http://localhost:5173). The Express server runs at [http://localhost:3001](http://localhost:3001), with a health-check endpoint at `/api/health`. Vite proxies frontend requests to `/api` through to Express. Employees, Inventory, and Sales use the shared Express app, session service, middleware, and route registration at `/api/employees`, `/api/inventory`, and `/api/sales`.

Run all three local demos together with `npm run dev:integration`. The module selector switches between their test screens. Employee demo accounts are `admin1`, `manager1`, `warehouse1`, `cashier1`, and `support1`, each with password `pass123`. Demo accounts and data are in memory and reset when the server restarts.

## Inventory test UI

The plain HTML-based UI exercises product creation and listing, stock adjustments, reorder levels, suppliers, supply orders, and delivery receiving. Inventory data is in memory and starts empty, so create a product before testing stock or purchasing flows.

Employee login and role resolution are not integrated yet. To enable the local demo warehouse session and start both development servers, run:

```bash
npm run dev:inventory
```

The demo session endpoint is mounted only in development mode, accepts loopback connections only, and grants the demo user Inventory permissions for manual testing. `npm run dev` starts the servers without enabling the demo session.
## Sales module

Sales is mounted in the shared backend at `/api/sales` and uses in-memory repositories for local development. The shared development container runs at port 3002. The catalog and cart APIs require a valid session and their Sales permissions; checkout, order reads, payments, and receipts also require the corresponding permission. Employee login/role resolution is not connected yet, so protected Sales routes return `401` until that module is integrated.

The frontend is a plain functional Sales checkout for exercising the API. To enable its local demo cashier session, start the dev server with `SALES_DEMO_MODE=true` set in the environment. For PowerShell:

```powershell
$env:SALES_DEMO_MODE = "true"
npm run dev
```

The demo session endpoint is mounted only in development mode and accepts requests only over a loopback connection. It grants the demo cashier the Sales permissions for local manual testing. Leave this option unset for normal development; it does not enable authentication in production. The page can add sample products to a cart, change or remove quantities, create an order, confirm cash payment, and display the issued receipt. All sales data remains in memory and resets when the server stops.

Once authenticated, the catalog response has the shared `{ "data": ... }` envelope:

```powershell
Invoke-RestMethod http://localhost:3002/api/health
Invoke-RestMethod http://localhost:3002/api/sales/products/4006381333931
```

Cart, order, payment, and receipt data is temporary and resets when the server stops. The Sales module remains independent of PostgreSQL and real card processing at this stage.

## Production

Build the TypeScript backend and frontend, then start the Express server:

```bash
npm run build
npm start
```

The frontend build is written to `dist` and served by Express. The backend is compiled to `server/dist`. Production startup currently fails closed until a persistent PostgreSQL-backed session store is integrated; the in-memory session store is for development only.

## Backend conventions

See [the shared backend infrastructure roadmap](docs/shared-backend-infrastructure-roadmap.md) and [API conventions](docs/backend-api-conventions.md) for middleware, authentication, RBAC, errors, route registration, configuration, and endpoint documentation conventions.

## Local backend container

Build and run the development container from this worktree:

```bash
docker build -t bean-counter-shared-backend:dev .
docker run -d --name bean-counter-shared-backend-dev -p 3002:3001 bean-counter-shared-backend:dev
```

The container serves the API and built frontend at [http://localhost:3002](http://localhost:3002). Check `/api/health` for status and use `docker logs -f bean-counter-shared-backend-dev` to follow logs. Stop it with `docker stop bean-counter-shared-backend-dev`. This is a local development container using in-memory sessions; production startup remains disabled until persistent session storage is integrated.

## Local PostgreSQL databases

The Compose file at `postgres/docker-compose.yml` starts three local PostgreSQL databases on host ports 5432, 5433, and 5434. Local development credentials are defined in that Compose file (`un1`/`pw1`, `un2`/`pw2`, and `un3`/`pw3`); do not reuse them outside local development.

Start them from the repository root:

```bash
docker compose -f postgres/docker-compose.yml up -d
```

Stop containers while preserving their data:

```bash
docker compose -f postgres/docker-compose.yml down
```

To remove the local database volumes and reinitialize from the SQL files, use `docker compose -f postgres/docker-compose.yml down -v`. This permanently deletes the local database data. The backend's PostgreSQL repositories and persistent session store are not integrated yet.
