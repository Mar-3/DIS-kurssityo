# Bean Counter

Bean Counter is a modular monolith: one Express application mounts the backend modules, with a React frontend served by Vite during development.

## Configuration

The app runs with default settings and does not require a `.env` file. To override the database ports or session secret, copy the root environment template and edit `.env`:

```bash
cp .env.example .env
```

The shared master database port is recorded as `MASTER_DB_PORT=5432`; it is managed outside this repository's employee database Compose stack. The employee primary and standby databases are published on host ports `5433` and `5434` by default. Set `EMPLOYEES_PRIMARY_PORT` or `EMPLOYEES_STANDBY_PORT` in `.env` to use different ports.

Both employee PostgreSQL containers listen on port `5432` inside Docker. The same configured host ports are used by Compose and by the employee module's local database connection defaults. `EMPLOYEES_PRIMARY_URL` and `EMPLOYEES_STANDBY_URL` can override those connection strings.

## Run locally

Start the databases and install the app dependencies:

```bash
docker compose up -d
npm install
npm run dev
```

The React frontend is available at [http://localhost:5173](http://localhost:5173). The shared Express server runs at [http://localhost:3001](http://localhost:3001), with a health check at `/api/health` and the employee module under `/api/employees-module`.

The plain employee test UI supports login/logout, employee listing and account creation for database administrators and sales managers, and audit-log viewing for database administrators. Start the databases, seed the sample accounts, and run `npm run dev`. The seeded accounts use password `pass123`; usernames include `admin1`, `manager1`, `warehouse1`, `cashier1`, and `support1`.

To seed sample employee accounts:

```bash
npm run seed
```

## Production build

```bash
npm run build
npm start
```

The production Express server serves the Vite build from `dist` and mounts the same backend modules.
