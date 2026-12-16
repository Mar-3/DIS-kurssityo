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

Install the app dependencies:

```bash
npm install
```

To try the employee UI without PostgreSQL, run the in-memory demo:

```bash
npm run dev:employees
```

Open the Vite URL shown in the terminal (normally [http://localhost:5173](http://localhost:5173)). Demo accounts use password `pass123`: `admin1`, `manager1`, `warehouse1`, `cashier1`, and `support1`. The in-memory data resets when the server restarts. `npm run dev:server:employees` starts only the API server in this same demo mode.

To test the PostgreSQL-backed routes, start the databases and run the regular dev command:

```bash
docker compose up -d
npm run seed
npm run dev
```

The Express server runs at [http://localhost:3001](http://localhost:3001), with a health check at `/api/health` and the employee module under `/api/employees-module`.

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
