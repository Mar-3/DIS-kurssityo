# DIS Course Project

A React frontend, Vite development server, and TypeScript/Express backend in one repository. The backend is a modular monolith; the frontend calls REST APIs and does not connect to databases.

## Getting started

Install the dependencies and start both development servers:

```bash
npm install
npm run dev
```

The frontend is available at [http://localhost:5173](http://localhost:5173). The Express server runs at [http://localhost:3001](http://localhost:3001), with a health-check endpoint at `/api/health`. Vite proxies frontend requests to `/api` through to Express. Employees, Inventory, and Sales use the shared Express app, session service, middleware, and route registration at `/api/employees`, `/api/inventory`, and `/api/sales`.

## Frontend

Start the backend and frontend with demo sign-in enabled:

```bash
npm run dev:integration
```

Open [http://localhost:5173](http://localhost:5173) and sign in with a demo account (password `pass123`). The sidebar shows only the pages the role is allowed to use:

| Account | Role | Pages |
|---|---|---|
| `admin1` | Database Administrator | All |
| `cashier1` | Cashier | Checkout, Sales receipts |
| `warehouse1` | Warehouse employee | Products & stock, Receive delivery, Supply orders, Reorder list, Suppliers, Locations, Receipts & billing |
| `manager1` | Sales Manager | Checkout, Sales receipts, Employees |
| `support1` | Customer Support | None yet |

A walkthrough that exercises the main business logic:

1. **admin1 or warehouse1:** create a location and a supplier. Create a product with a reorder level, open it, then assign the location and link the supplier.
2. **Reorder list:** the new product (stock 0) is listed. Choose the supplier and create a supply order, then submit it.
3. **Receive delivery:** choose the order and press *Receive everything remaining*, then book it. *Submit again* repeats the same request with the same idempotency key and returns the original receipt without adding stock twice.
4. **cashier1, Checkout:** scan or tap products, pay in cash, or pay by card. The development card terminal lets you approve or decline the payment.
5. **warehouse1, Receipts & billing:** supplier purchases and customer purchases are listed separately. The product's stock movements show the sale.

Inventory data persists when `INVENTORY_DATABASE_URL` is set (see `.env.example`). Employees and Sales data are still in memory and reset when the server restarts. The card terminal buttons call `POST /api/sales/dev/card-payments/:paymentId/outcome`, which exists only when `NODE_ENV=development`.

## Sales module

Sales is mounted in the shared backend at `/api/sales` and uses in-memory repositories for local development. The shared development container runs at port 3002. The catalog and cart APIs require a valid session and their Sales permissions; checkout, order reads, payments, and receipts also require the corresponding permission. Employee login/role resolution is not connected yet, so protected Sales routes return `401` until that module is integrated.

Use the **Checkout** and **Sales receipts** pages in the frontend (see [Frontend](#frontend)).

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
