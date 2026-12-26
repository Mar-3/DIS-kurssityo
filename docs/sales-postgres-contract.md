# Sales PostgreSQL Contract

This document records the Sales database mapping decisions. The runtime adapter schema is in `postgres/init/sales/01-schema.sql`, with an existing-database migration in `postgres/migrations/sales/V20261226_01__wire_sales_runtime.sql`. Sales owns its transactional tables and does not create cross-database foreign keys into Employees or Inventory.

## Mapping decisions

- Use `uuid` for generated IDs; TypeScript exposes them as opaque strings.
- Store currency amounts in `bigint` minor units. Add checks limiting values to `0..9007199254740991` so the current TypeScript `number` representation remains a safe integer. If higher limits are ever needed, change the TypeScript amount type to `bigint` or decimal strings before relaxing the constraint.
- Store product EANs as `varchar(13)` and never cast them to numbers. Check digit/length validation remains in the application; database checks can provide a second basic digits/length guard.
- Store quantity as `integer`, with `quantity > 0` and a documented application maximum of 10,000.
- Use `timestamptz` for instants; application values are UTC ISO timestamps.
- Store order-item name, EAN, quantity, unit price, and line total as immutable sale-time snapshots. Do not rely on a foreign key to the replicated catalog for historical orders.
- Customer and employee IDs are references owned by separate modules/databases. Store their identifiers on the order/receipt without cross-database foreign keys. Do not duplicate employee account or customer profile data.
- PostgreSQL `jsonb` is used only for the already-structured receipt payload and outbox payload, where exact event/receipt snapshots are useful. Relational columns remain the source of order/payment state.
- Carts are stored in `app.cart` and removed a day after they expire. A lease on the row (`locktoken`, `lockeduntil`) keeps API instances from changing the same cart at once. Cart writes do not wait for the synchronous standby.

## Tables and constraints

### `sales_product_catalog_replica`

Read-only to Sales application writes; populated by the agreed catalog replication process.

| Column | Type | Constraints / purpose |
|---|---|---|
| `ean` | `varchar(13)` | Primary key; string preserving leading zeroes |
| `name` | `text` | Replicated product display name |
| `unit_price_minor` | `bigint` | Non-negative and no greater than `9007199254740991` |
| `currency` | `char(3)` | ISO 4217 code |
| `active` | `boolean` | Whether checkout may sell the product |
| `catalog_updated_at` | `timestamptz` | Source update time |
| `replicated_at` | `timestamptz` | Last successful replication time |

Primary key on `ean`; index `(active, ean)` only if query planning shows it helps. A single-key EAN lookup is already supported by the primary key.

### `sales_orders`

| Column | Type | Constraints / purpose |
|---|---|---|
| `id` | `uuid` | Primary key |
| `cart_id` | `uuid` | ID of the temporary source cart; audit correlation only |
| `customer_id` | `uuid` | Required customer reference; no cross-database FK |
| `employee_id` | `uuid` | Required trusted employee reference; no cross-database FK |
| `status` | `text` | Check: `pending_payment`, `paid`, `completed`, `cancelled`, `refund_pending`, `refunded` |
| `currency` | `char(3)` | Order currency |
| `subtotal_minor` | `bigint` | Safe non-negative minor units |
| `total_minor` | `bigint` | Safe non-negative minor units |
| `idempotency_key` | `text` | Client-supplied key for checkout operation |
| `idempotency_scope` | `uuid` | Employee scope for the key |
| `request_fingerprint` | `text` | Stable hash/canonical fingerprint for conflict detection |
| `created_at` | `timestamptz` | Creation time |
| `paid_at` | `timestamptz` nullable | Successful payment time |
| `completed_at` | `timestamptz` nullable | Receipt/outbox completion time |

Unique `(idempotency_scope, idempotency_key)`; index `(created_at)`, `(customer_id, created_at)`, and `(employee_id, created_at)` for likely receipt/audit queries. Keep monetary checks consistent with `sales_order_items` totals.

### `sales_order_items`

| Column | Type | Constraints / purpose |
|---|---|---|
| `id` | `uuid` | Primary key |
| `order_id` | `uuid` | Required FK to `sales_orders(id)` with delete restricted |
| `product_ean` | `varchar(13)` | EAN snapshot; deliberately no catalog FK |
| `product_name` | `text` | Name snapshot |
| `quantity` | `integer` | Check `1..10000` |
| `unit_price_minor` | `bigint` | Safe non-negative minor units |
| `line_total_minor` | `bigint` | Safe non-negative minor units; equals quantity × unit price |

Index `(order_id)`; optional `(product_ean, order_id)` only if Sales reporting later needs it. Insert item rows in the same DB transaction as their order.

### `sales_payments`

| Column | Type | Constraints / purpose |
|---|---|---|
| `id` | `uuid` | Primary key |
| `order_id` | `uuid` | Required FK to `sales_orders(id)` |
| `method` | `text` | Check: `cash` or `card` |
| `status` | `text` | Check: `pending`, `processing`, `succeeded`, `failed`, `cancelled`, `refunded` |
| `amount_minor` | `bigint` | Safe non-negative minor units |
| `currency` | `char(3)` | Must match order currency |
| `provider_reference` | `text` nullable | Opaque provider reference only |
| `provider_event_id` | `text` nullable | Provider callback dedupe key; unique with provider name when integration is added |
| `amount_received_minor` | `bigint` nullable | Cash tender only |
| `change_minor` | `bigint` nullable | Cash change only |
| `idempotency_scope` | `uuid` | Employee scope |
| `idempotency_key` | `text` | Payment request key |
| `request_fingerprint` | `text` | Detects key reuse with a different request |
| `created_at`, `updated_at` | `timestamptz` | Attempt lifecycle timestamps |

Unique `(idempotency_scope, idempotency_key)` and index `(order_id)`. Add a partial unique index on `order_id` where `status = 'succeeded'` to prevent two simultaneous successful payments. If refunds/split tender are implemented, revisit this constraint and model successful captures explicitly rather than weakening it without a replacement invariant. Never add PAN, CVV, PIN, magnetic-stripe, or raw provider request-body columns.

### `sales_receipts`

| Column | Type | Constraints / purpose |
|---|---|---|
| `id` | `uuid` | Primary key |
| `order_id` | `uuid` | Required FK to `sales_orders(id)`; unique, one receipt per sale |
| `payment_id` | `uuid` | Required FK to `sales_payments(id)` |
| `receipt_number` | `text` | Unique human-readable receipt identifier |
| `issued_at` | `timestamptz` | Issue time |
| `payload` | `jsonb` | Structured immutable receipt response, based on order/payment snapshots |

Create only after a payment succeeds. The row is committed with order completion and the inventory outbox event. Retrieval by order ID returns this stored representation.

### `sales_outbox`

| Column | Type | Constraints / purpose |
|---|---|---|
| `id` | `uuid` | Stable event ID / primary key |
| `event_type` | `text` | For example `sales.sale-completed` |
| `event_version` | `integer` | Payload schema version |
| `aggregate_id` | `uuid` | Sales order ID |
| `payload` | `jsonb` | Event snapshot containing event ID, order ID, occurrence time, and EAN/quantity lines |
| `status` | `text` | Check: `pending`, `delivered`, `failed` |
| `attempt_count` | `integer` | Non-negative delivery attempts |
| `available_at` | `timestamptz` | Retry scheduling time |
| `created_at` | `timestamptz` | Enqueue time |
| `delivered_at` | `timestamptz` nullable | Inventory acknowledgement time |
| `last_error` | `text` nullable | Sanitized operational error, no credentials or card data |

Unique `(event_type, aggregate_id)` for the single sale-completed event per order; index `(status, available_at, created_at)` for pending work. Dispatcher claims pending rows in a short transaction with `FOR UPDATE SKIP LOCKED`, calls the Inventory module port outside the claim transaction, then marks delivered after acknowledgement. Failed calls retain the same event ID and schedule a retry. Inventory deduplicates by event ID/order ID. This is at-least-once delivery with idempotent application, not a claim of distributed exactly-once execution.

## Transaction boundaries for S-16

1. **Checkout:** insert order and all immutable items in one transaction. Enforce checkout idempotency through the unique scoped key; on conflict, compare fingerprints and return the stored order or a conflict.
2. **Cash confirmation:** lock the pending order, validate amount and absence of a successful payment, then insert succeeded payment, set the order to completed, insert receipt and outbox event in one transaction. A repeated key returns the existing result.
3. **Card initiation:** persist/identify the idempotent attempt and use the same provider idempotency key when calling the provider. Provider I/O is outside a database transaction. Persist provider reference/status and reconcile ambiguous timeouts before another charge is attempted.
4. **Card outcome:** verify the provider event before opening the transaction; deduplicate its provider event ID; lock/update the payment and pending order; on success create receipt and outbox event and mark completed atomically.
5. **Inventory delivery:** outbox row writes are atomic with sale completion. Delivery itself is an in-process call into the Inventory module after claim, with stable event IDs and retry on missing acknowledgement.

The exact locking statements, isolation level, migration naming, retention policy, and provider-event uniqueness shape are to be finalized with the actual PostgreSQL version and module contracts. No Sales code should open connections to the Inventory or Employees databases.
