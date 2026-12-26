# Database ownership and integration roadmap

Updated: 2026-12-17

This roadmap tracks the separation of Employees, Inventory, and Sales data across three PostgreSQL databases. Module services use their own database; cross-module workflows go through backend application interfaces and events. Inventory owns product data and stock. Sales receives a read-only logical replica of the product catalog.

## Progress

| Work | Status | Notes |
|---|---|---|
| Inspect Compose and current initialization SQL | Complete | The previous Compose file mounted the same full schema and seed scripts in all three databases. |
| Compare the three existing databases and establish table authority | Blocked | Project containers and named volumes were absent from the current Docker context. PostgreSQL services on local ports 5432 and 5433 rejected the repository credentials; 5434 was closed. Their schemas, records, and conflicts remain unknown. No source was selected. |
| Split fresh-install schemas by ownership | Complete in repository | New module-specific initialization creates only the tables listed below. Existing volume contents are not changed by this work. |
| Keep only local foreign keys | Complete for fresh installs | Cross-module employee, role, and product IDs remain scalar references and are validated through backend module interfaces. Existing database FK removal is gated in versioned migrations. |
| Prepare existing-database migrations | Drafted, not executed | `V20261217_01` adds target fields/tables; `V20261217_02` requires explicit migration and backup settings and refuses to drop non-empty non-owned tables. Data movement and sequence repair require a source-authority decision first. |
| Prepare Inventory → Sales catalog replication | Prepared, not activated | Inventory publishes selected catalog columns. Sales has a shape-compatible `app.product` target with application `SELECT` only. Subscription creation is a separate manual step after existing catalog reconciliation. Stock and buy-in values are excluded. |
| Primary/standby streaming replication | Complete for fresh installs | Each database has a hot standby (`database{1,2,3}_standby`, ports 5435–5437). Inventory and Sales are synchronous, Employees asynchronous. Verified on 2026-12-19 against a fresh PostgreSQL 19 stack: streaming, sync blocking and async fallback, standby restart, and catalog replication through to the Sales standby. See [`postgres/replication/README.md`](../postgres/replication/README.md). Application read routing to standbys is not implemented; module connections use the primary. |
| Wire Employees and Sales runtime storage | Complete in repository | Employees login, account listing/creation, and audit records use the Employees database. Sales catalog reads use the logical replica; orders, payments, receipts, and outbox records use Sales. Sessions and temporary carts remain in memory. Fresh installs activate the catalog subscription through Compose. Existing Sales databases need the guarded runtime migration. |
| Verify schemas and data against live PostgreSQL | Blocked | Static allocation and migration-safety tests pass. Live schema, FK, seed, sequence, and data-preservation checks require authenticated access to the intended databases. |

## Table ownership

| Database | Owned tables |
|---|---|
| Employees | `useraccount`, `employee`, `role`, `rolepermissionlink`, `auditrecord` |
| Inventory | `product`, `location`, `productlocation`, `supplier`, `productsupplier`, `supplyorder`, `supplyorderproduct`, `deliveryreceipt`, `deliveryreceiptitem`, `stockmovement`, `processedsaleevent`, `catalogoutbox` |
| Sales | `customer`, `customerorder`, `orderitem`, `payment`, `receipt`, `salesoutbox`; read-only replicated `product` catalog |

## Next steps

1. Provide authenticated, read-only URLs for the three intended databases and run `postgres/inspect-existing.ps1`.
2. Compare per-table counts and fingerprints, then have the data owner resolve any conflicts and approve the authoritative source map.
3. Back up all three databases and verify the backups before planning any data movement.
4. Review and apply additive migrations, transfer only approved data while preserving IDs, repair identity sequences, and verify relationships and counts.
5. After review and explicit approval, apply the gated cleanup migrations; then reconcile the Sales catalog and activate its subscription.
6. Run live schema, FK, seed, sequence, and replication checks. Do not mark the blocked work complete until these pass.

Detailed run instructions and migration safety requirements are in [`postgres/migrations/README.md`](../postgres/migrations/README.md).
