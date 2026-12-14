# DIS Course Project

A React frontend, Vite development server, and TypeScript/Express backend in one repository. The backend is a modular monolith; the frontend calls REST APIs and does not connect to databases.

## Getting started

Install the dependencies and start both development servers:

```bash
npm install
npm run dev
```

The frontend is available at [http://localhost:5173](http://localhost:5173). The Express server runs at [http://localhost:3001](http://localhost:3001), with a health-check endpoint at `/api/health`. Vite proxies frontend requests to `/api` through to Express. The Employees, Inventory, and Sales routers are registered at `/api/employees`, `/api/inventory`, and `/api/sales`.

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
