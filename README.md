# DIS Course Project — Bean Counter

A grocery store management system made of two independent applications and their databases:

```
DIS-kurssityo/
├── frontend/   React + Vite single-page app. Talks to the backend only through /api.
├── backend/    TypeScript/Express REST API (modular monolith: Employees, Inventory, Sales).
├── postgres/   One PostgreSQL primary + hot standby per module, with replication.
└── docs/       Data models and roadmaps.
```

`frontend/` and `backend/` each have their own `package.json`, lockfile, `.env`, Dockerfile and tests. Neither imports, builds or serves the other. You can run, build and deploy them separately. They share only the HTTP API.

## Running locally

Start the databases (optional; without them Inventory uses in-memory storage):

```bash
docker compose -f postgres/docker-compose.yml up -d
```

**Backend.** API on <http://127.0.0.1:3001>, health check at `/api/health`:

```bash
cd backend
cp .env.example .env        # first time only
npm install
npm run dev:demo            # npm run dev = the same without the demo accounts
```

**Frontend.** Open <http://127.0.0.1:5173>:

```bash
cd frontend
npm install
npm run dev
```

The frontend always calls the relative path `/api`. In development, Vite forwards those requests to the backend at `API_PROXY_TARGET` (default `http://127.0.0.1:3001`, see `frontend/.env.example`). The browser therefore sees a single origin, and the session cookie needs no CORS setup.

| Folder | Command | What it does |
|---|---|---|
| `backend` | `npm run dev` / `npm run dev:demo` | API with reload on change; `dev:demo` also enables the demo accounts |
| `backend` | `npm test` | Unit and HTTP tests (no database needed) |
| `backend` | `npm run test:postgres` | Opt-in PostgreSQL adapter tests, see `backend/tests/README.md` |
| `backend` | `npm run typecheck` / `npm run build` / `npm start` | Type check / compile to `backend/dist` / run the compiled API |
| `backend` | `npm run generate:eans` | Generate valid EAN codes for test products |
| `frontend` | `npm run dev` | Dev server with hot reload |
| `frontend` | `npm run build` / `npm run preview` | Build static files to `frontend/dist` / serve that build locally |

## Using the app

Sign in with a demo account (password `pass123`). The backend must run with `npm run dev:demo`. The sidebar shows only the pages the role is allowed to use:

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

## Backend

The API is mounted at `/api/employees`, `/api/inventory` and `/api/sales`. Every module route except login requires a session and the matching permission. Responses use the `{ "data": ... }` / `{ "error": ... }` envelope.

Storage per module:

- **Inventory** uses PostgreSQL when `INVENTORY_DATABASE_URL` is set in `backend/.env` (see `backend/.env.example`), and in-memory storage otherwise.
- **Employees and Sales** are still in memory and reset when the backend restarts.

Development-only behaviour (`NODE_ENV=development`):

- the demo accounts (`EMPLOYEES_DEMO_MODE=true`, set by `npm run dev:demo`);
- the card-terminal simulator, `POST /api/sales/dev/card-payments/:paymentId/outcome`.

Production startup fails closed until sessions are stored in PostgreSQL. The in-memory session store is for development only.

## Containers

Each app has its own image. Build them from their own folders:

```bash
docker build -t bean-counter-backend backend
docker build -t bean-counter-frontend frontend
```

- The **backend image** serves only the API, on port 3001.
- The **frontend image** is nginx serving the built files on port 80. It forwards `/api/` to `API_UPSTREAM`, the backend's base URL without a trailing slash.

Running them together on one Docker network:

```bash
docker network create bean-counter
docker run -d --name bean-counter-api --network bean-counter -e EMPLOYEES_DEMO_MODE=true bean-counter-backend
docker run -d --name bean-counter-web --network bean-counter -p 8080:80 -e API_UPSTREAM=http://bean-counter-api:3001 bean-counter-frontend
```

Then open <http://localhost:8080>. To give the backend container a database, pass `-e INVENTORY_DATABASE_URL=...` with an address the container can reach.

## PostgreSQL databases

`postgres/docker-compose.yml` starts one primary and one read-only hot standby per module:

| Module | Primary | Standby | Credentials |
|---|---|---|---|
| Employees | 5432 | 5435 | `un1` / `pw1` / `db1` |
| Inventory | 5433 | 5436 | `un2` / `pw2` / `db2` |
| Sales | 5434 | 5437 | `un3` / `pw3` / `db3` |

These credentials are for local development only. See `postgres/replication/README.md` for the replication setup and checks.

- Stop the databases and keep their data: `docker compose -f postgres/docker-compose.yml down`.
- Delete the data and reinitialize from the SQL files: `docker compose -f postgres/docker-compose.yml down -v`. This permanently deletes the local data.

## Frontend Features

The frontend is a React + Vite SPA served on port 5173. It talks to the backend only through `/api` (Vite proxies these requests in development), so the browser sees a single origin and no CORS setup is needed.

### Pages by section

| Section | Page | What you do |
|---------|------|-------------|
| Sales | Checkout | Scan/enter EAN, add items, pay Cash or Card → receipt with sequential ID |
| Sales | Sales receipts | View customer purchases, print, refund, CSV export |
| Inventory | Products & stock | View products, stock, margins; edit pricing and reorder level |
| Inventory | Receive delivery | Scan barcodes, record deliveries, book stock |
| Inventory | Supply orders | Create supplier orders, submit them |
| Inventory | Reorder list | See products below reorder level |
| Inventory | Suppliers | Manage suppliers |
| Inventory | Locations | Manage storage locations |
| Inventory | Receipts & billing | View supplier and customer purchases |
| Employees | Employees | Manage employee accounts |
| Employees | Audit log | View audit trail |

### Demo accounts (password `pass123` for all)

| Account | Role | Pages |
|---------|------|-------|
| `admin1` | Database Administrator | All pages |
| `manager1` | Sales Manager | Checkout, Sales receipts, Employees |
| `warehouse1` | Warehouse employee | All inventory pages |
| `cashier1` | Cashier | Checkout, Sales receipts |
| `support1` | Customer Support | None yet |

### Session and IDs
- Sign-in uses `POST /api/employees/login`; the session cookie (`bean_counter_session`) is same-origin, no CORS needed.
- Newly created products, receipts, and orders get UUID IDs (e.g. `0cf57ce1-...`) from `crypto.randomUUID()`, not short sequential names.
