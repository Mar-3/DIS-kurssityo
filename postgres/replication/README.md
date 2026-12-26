# Replication

Implements the replication design: centralized primary-copy replication with one primary and one hot standby per module database, plus a read-only product catalog copy in Sales.

| Data | Replica | Mechanism | Mode |
|---|---|---|---|
| Employees (`database1`, port 5432) | `database1_standby` (port 5435) | Streaming (physical) | Async |
| Inventory (`database2`, port 5433) | `database2_standby` (port 5436) | Streaming (physical) | Sync |
| Sales (`database3`, port 5434) | `database3_standby` (port 5437) | Streaming (physical) | Sync |
| Product catalog (Inventory `app.product`: id, name, EAN, active, sale price, currency, version, updatedat) | `app.product` in Sales | Logical (publication / subscription) | Async |

Standbys are read-only (`hot_standby=on`) and accept the same database credentials as their primary. Only the primaries accept writes. Reads that lead to a write, such as a stock check before a sale, must go to the primary.

## Files

- `configure-primary.sh` is sourced on each primary's first initialization through `init/*/90-streaming-replication.sh`. It creates the `streaming_replicator` role and the standby's physical replication slot, allows replication connections in `pg_hba.conf`, and sets `synchronous_standby_names` for Inventory and Sales with `ALTER SYSTEM`.
- `start-standby.sh` is the standby entrypoint. On an empty volume it clones the primary with `pg_basebackup` through the slot, then writes `standby.signal`, `primary_conninfo` (with `application_name`) and `primary_slot_name`. On later starts it resumes streaming.
- `enable-sales-subscription.sql` creates the Sales catalog subscription. Run it once, manually; see below.

## Start

```sh
cd postgres
docker compose up -d
docker compose ps        # six PostgreSQL services should become healthy
docker compose ps -a     # sales-catalog-replication-setup should exit successfully
```

Compose runs `sales-catalog-replication-setup` after Inventory and Sales are healthy. It creates the logical subscription once and waits until the initial catalog snapshot is copied, so the API does not start with a partial catalog. To retry a failed setup, inspect the service logs and run `docker compose run --rm sales-catalog-replication-setup` after correcting the cause.

Initialization scripts run only on an empty data volume. A primary volume created before this setup has no replication role, slot or publication, and its standby will keep retrying `pg_basebackup`. Recreate the volumes or apply the matching migration and replication setup by hand. Existing Sales volumes also need the Sales runtime schema update before running the new API; retain a verified backup and reconcile existing records first.

## Check status

```sh
# On a primary: the standby, its state, and sync/async
docker exec database2 psql -U un2 -d db2 -c "SELECT application_name, state, sync_state, replay_lag FROM pg_stat_replication"
# On a standby: should print t, then streaming
docker exec database2_standby psql -U un2 -d db2 -Atc "SELECT pg_is_in_recovery()" -c "SELECT status FROM pg_stat_wal_receiver"
# Catalog subscription in Sales
docker exec database3 psql -U un3 -d db3 -c "SELECT subname, subenabled FROM pg_subscription" -c "SELECT pid, last_msg_receipt_time FROM pg_stat_subscription"
```

## Sync standby failure (Inventory, Sales)

A sync primary waits until its standby has flushed each commit. If the standby is down, commits block. PostgreSQL's `statement_timeout` does not end this wait, so the API stops waiting after 12 seconds, answers `503`, and cancels the waiting backend to free its locks and connection. The change then stays on the primary without a standby copy, and a retry with the same idempotency key finds it. Reads keep working, but every write is slow and reported as failed until the administrator switches the primary to async until the standby recovers:

```sh
docker exec database3 psql -U un3 -d db3 -c "ALTER SYSTEM SET synchronous_standby_names = ''" -c "SELECT pg_reload_conf()"
# after the standby is streaming again:
docker exec database3 psql -U un3 -d db3 -c "ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (sales_standby)'" -c "SELECT pg_reload_conf()"
```

Restore the value with `SET`, not `ALTER SYSTEM RESET`: the value was itself set with `ALTER SYSTEM`, so `RESET` removes it and leaves the primary async.

## Failover (primary lost)

```sh
docker exec database2_standby psql -U un2 -d db2 -c "SELECT pg_promote()"
```

The promoted standby has a copy of the old primary's `synchronous_standby_names`. Set it to `''` on the promoted server, otherwise its commits wait for a standby that does not exist. Point the application's writes at it, and build a new standby from it before you switch back to sync.

Two limits of this setup:

- **Employees (async):** changes committed just before the failure may be missing on the standby. Check the latest account and role changes after promotion and apply any that are missing.
- **Catalog subscription:** the logical replication slot `sales_product_catalog_sub` lives on the Inventory primary and is not copied to the standby. After an Inventory failover, recreate the subscription in Sales against the new primary, comparing the catalogs first or using `copy_data = true` on an empty catalog. Checkout keeps working in the meantime: it confirms each price with Inventory, and refuses products whose price differs from the Sales catalog. `GET /api/health` reports `catalogReplication: failing` until the subscription works again. Only while Inventory itself is unreachable does checkout rely on the Sales catalog alone.

## Security notes

The default replication passwords in `docker-compose.yml` are for local development only. Override `STREAMING_REPLICATION_PASSWORD` and `INVENTORY_CATALOG_REPLICATION_PASSWORD` in `postgres/.env` everywhere else. Replication connections use SCRAM, but no TLS (`sslmode=disable`); hosts on separate machines need TLS (requirement 31).
