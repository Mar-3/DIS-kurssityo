# Existing database migration plan

## Safety status

These scripts are tested on throwaway databases only, and have **not** been run on the project's own data. The project Compose containers and their `db1_data`/`db2_data`/`db3_data` volumes were not present in the Docker engine during inspection. Windows PostgreSQL services accepted TCP on 5432 and 5433, but rejected the credentials in the repository Compose file; 5434 was closed. Their contents therefore remain unknown, and no authoritative source has been selected for any table.

Run the read-only inspection after obtaining the correct connection URLs:

```powershell
$env:EMPLOYEES_DATABASE_URL = 'postgresql://...'
$env:INVENTORY_DATABASE_URL = 'postgresql://...'
$env:SALES_DATABASE_URL = 'postgresql://...'
./postgres/inspect-existing.ps1
```

The report prints PostgreSQL version, columns, constraints, row counts, and deterministic row fingerprints. It does not print row contents or password hashes. Review table counts and fingerprints across all databases, inspect application-specific relationships, and establish an authoritative source per table before preparing a data transfer. A fingerprint mismatch is a conflict; do not resolve it by picking the database with the most rows.

## Stages

1. Take and verify backups of all source databases. Record backup IDs and PostgreSQL versions.
2. Compare the read-only inspection output and decide the source of truth for each table. If rows conflict and the owner cannot establish authority, stop here.
3. Apply the matching `V20261217_01` additive migration only after a reviewed migration plan. It retains all legacy tables and rows while adding the target module fields and supporting tables. For Sales, apply `V20261226_01__wire_sales_runtime.sql` after `V20261217_01`; it refuses to replace legacy transactional tables if they contain data. Then apply `V20261226_02__one_successful_payment_per_order.sql`, which stops if any order already has several successful payments, `V20261226_03__one_order_per_cart.sql`, which stops if any cart already has several orders, `V20261226_10__order_indexes_and_customer_link.sql`, `V20261226_20__carts.sql`, and `V20261226_30__open_payment_index.sql`. For Employees, apply `V20261226_20__sessions.sql`. The API does not start without the session and cart tables. For Inventory, apply `V20261226_01__stock_reservations.sql` before starting an API version that reserves stock at checkout, then `V20261226_10__unique_supplier_delivery_reference.sql`; it stops if a supplier delivery reference was already received more than once.

   Then apply `V20261226_11__complete_runtime_schema.sql` in all three modules (in version order, so before the `_20_` and `_30_` files). It adds what older databases still lack compared with `postgres/init`. In Inventory it moves each legacy location quantity to the product's stock and keeps the old columns as a record. It stops, and changes nothing, while Inventory products lack an EAN, price or currency, supply order lines lack a quantity, price, currency or product name, several locations share a code, or Sales catalog rows lack an EAN, price or currency. `V20261217_01` adds these columns empty, so the owner has to fill them in first.

   Within a module, version order (the file name order) is always a correct order, and every file except `V20261217_02` can be run again safely. `backend/tests/postgres/database-migrations.test.ts` checks this from each earlier schema, and discovers new files by itself.
4. Transfer only owner-approved rows into their target database. Preserve IDs. Before applying the retirement migration, verify imported row counts/fingerprints and ensure every non-owned legacy table in the source database is empty. This repository does not automate or delete source rows.
5. Review the `V20261217_02` retirement script with the verified backup IDs. It refuses to run without explicit session settings and refuses to drop a non-owned table that still contains rows. Do not set those flags until the transfer is verified and the responsible owner approves the destructive schema cleanup.
6. Correct identity sequences from preserved IDs, then run the allocation verification queries.

Example for a reviewed, approved retirement migration (do not run until stages 1–5 are complete):

```powershell
psql $env:EMPLOYEES_DATABASE_URL -X -v ON_ERROR_STOP=1 `
  -c "SET app.ownership_migration_approved = 'yes'" `
  -c "SET app.ownership_backup_reference = 'verified-backup-id'" `
  -f ./postgres/migrations/employees/V20261217_02__retire_empty_nonowned_tables.sql
```

Each database has a separate migration directory. `V20261217_01` is additive. `V20261226_01` creates the Sales adapter schema on a fresh install and replaces only empty legacy Sales transaction tables; it aborts when order, payment, receipt, or outbox rows exist. `V20261217_02` removes cross-module FK constraints in Sales while retaining their ID columns, then drops only empty non-owned legacy tables. It contains no `DELETE`, `TRUNCATE`, or `CASCADE`. Legacy data conflicts or non-empty copies block it.

## Application logins

The API connects as `employees_application`, `inventory_application`, and `sales_application`, not as a superuser. Compose creates them on every start through `application-roles-setup`, which runs `postgres/roles/setup.sh`, so existing volumes get them too. For a database outside Compose, run the matching file as a superuser after the migrations:

```sh
APPLICATION_ROLE_PASSWORD='...' psql "$SALES_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f postgres/roles/sales.sql
```

A migration that adds a table must also add its privileges to `postgres/roles/<module>.sql`.

## Fresh installs

Fresh installs use `postgres/init/{employees,inventory,sales}` only. Existing volumes do not rerun entrypoint initialization. Compose keeps the old named-volume keys and container names, pins PostgreSQL 19 (the major version of the existing local volumes), maps the databases to module service names, and uses the original host ports 5432–5434 by default. Each primary also has a streaming-replication hot standby on host ports 5435–5437; see [`../replication/README.md`](../replication/README.md). Override the `*_HOST_PORT` settings if these ports are occupied. Inspect the major version and backup before attaching any older volume; PostgreSQL data directories cannot be safely downgraded by changing the image tag.

## Logical catalog replication

Inventory publishes `app.product` columns for ID, name, EAN, active state, sale price, currency, product version and update time. The publication omits buy-in price, locations, and stock. Sales has a shape-compatible `app.product` replica and its application role has `SELECT` only. The table name matches on publisher and subscriber as required by PostgreSQL logical replication. After both databases are initialized and replication credentials are provisioned, run `postgres/replication/enable-sales-subscription.sql` once in Sales. For a fresh, empty Sales catalog keep `INVENTORY_CATALOG_COPY_DATA=true` to take the initial snapshot. For an existing catalog, compare and reconcile every product first; use `false` only after confirming the Sales rows already match Inventory. The script creates the Inventory-owned replication slot. No subscription is attempted by initialization, so startup order or an unavailable publisher cannot partially initialize Sales.
