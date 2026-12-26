# Bean Counter — Sales / Cash Register Backend Roadmap

## Purpose and assumptions

This document plans the Sales module only. It follows the modular monolith: Express handles HTTP, application services coordinate use cases, and repositories/adapters hide storage and other modules. The Sales database owns orders, order items, payments, receipts, and the inventory-delivery outbox. The replicated product catalog in the Sales database is the checkout lookup source and is read-only to Sales. Sales does not connect to Inventory or Employees databases directly.

The first implementation can use in-memory adapters and fixtures. Those adapters support development and tests, but do not provide persistence, cross-process consistency, or reliable event delivery. Amounts in TypeScript are represented as integer minor units (for example, euro cents); PostgreSQL can store them as integer minor units or `numeric` with a carefully tested mapping. EANs remain strings so leading zeroes are retained. The API examples below use `/api/sales` as a proposed prefix.

## A. Feature breakdown

| Feature | What it does and why it is needed | Initial implementation | PostgreSQL/frontend independent? |
|---|---|---|---|
| Product lookup | Resolves a scanned or manually entered EAN to the name and current sale price used at checkout. | Define `ProductCatalogRepository`; implement EAN validation and a fixture-backed adapter. Lookup reads the Sales database's replicated catalog through an adapter when available. | Yes for rules and mocked lookup. Real catalog reads wait for PostgreSQL and catalog replication. |
| Cart operations and pricing | Maintains a cashier's temporary basket and calculates line and basket totals consistently. | Cart service, cart repository interface, in-memory adapter, currency-safe calculations, quantity and product checks. | Yes. A frontend is only needed to consume the API. |
| Order creation | Converts a valid cart to a Sales-owned order and immutable order-item price/name snapshots, with customer and employee references. | Order use-case service, validation, repository contracts, deterministic mock adapter. Recheck product availability and price at checkout; return a changed-price/invalid-product conflict for cashier review. | Yes for business rules and mocked flows. Durable order creation waits for PostgreSQL. |
| Payments | Records cash/card payment attempts and status against an order, without holding card credentials. | Payment state machine and provider port. Cash confirmation is a service action; card uses a fake provider in tests. | Yes for state rules and port. Real card processing waits for provider onboarding/integration. |
| Receipts | Produces a structured, reproducible record for a completed sale. | Receipt builder from the paid order and successful payment; repository contract and mock retrieval. | Yes. Persistent receipt storage waits for PostgreSQL; document rendering/printing is outside this backend plan. |
| Inventory coordination | Ensures successful sales are communicated so Inventory can deduct quantities, with retries and duplicate protection. | Define a versioned `SaleCompleted` event and inventory port; append a stable event to an in-memory deduplicating outbox. | Event contract and orchestration are yes. Durable outbox, delivery/retry guarantees, and Inventory adapter wait for PostgreSQL and the Inventory module. |
| HTTP API | Exposes the use cases as JSON REST endpoints and maps validation/domain failures to stable HTTP errors. | Express routes/controllers, request validation, error mapping, and API tests over in-memory adapters. | Yes. No frontend dependency. |

## B. Development tasks

Task statuses are tracked below. Tasks are ordered so early work is useful independently; dependencies refer to task IDs in this table.

### Checkpoints

| Checkpoint | Scope | Status | Notes |
|---|---|---|---|
| CP-0 — Worktree and module foundation | Create the `codex/sales-module` worktree, add the module boundary and TypeScript domain/application foundation. | Complete | Worktree created at `.worktrees/sales-module` on branch `codex/sales-module`; foundational TypeScript sources compile. |
| CP-1 — Lookup and in-memory cart | EAN validation, mock catalog, cart operations, and integer-minor-unit calculations (S-01–S-07). | Complete | Implemented and type-checked with the available TypeScript compiler. API wiring and automated tests remain in CP-3. |
| CP-2 — Checkout and order lifecycle | Price recheck, order snapshots, payment, receipt, and sale-completion contract (S-08–S-12). | Complete | In-memory flow implemented. Persistence atomicity, provider callbacks, and durable delivery remain in CP-4. |
| CP-3 — HTTP surface and verification | Express routes, JSON validation/error mapping, API/use-case verification (S-13–S-14). | Complete | Server build and 33 tests pass, including Inventory coverage and the cross-module checkout, catalog update, stock deduction, and retry flow. |
| CP-4 — Persistent and cross-module integrations | PostgreSQL, durable outbox, Inventory/Employees/card integrations (S-15–S-20). | In progress | In-memory Inventory and Employee context adapters are wired. PostgreSQL, durable Sales delivery, persistent Employees auth, and card provider remain. |

| ID / task | Description and expected result | Dependencies | Priority | Status |
|---|---|---|---|---|
| S-01 — Establish Sales module boundaries | Create the module layout, application composition point, and dependency direction. Result: HTTP/application/business code depends on interfaces, not Express or database clients. | None | High | Complete |
| S-02 — Define domain types and errors | Add the models and discriminated lifecycle/status types in Section E; define stable domain errors. Result: all later tasks share explicit contracts. | S-01 | High | Complete |
| S-03 — Define repository and port interfaces | Define catalog, cart, order, payment, receipt, outbox, ID/clock, and card provider interfaces. Result: storage and external integrations are replaceable adapters. | S-02 | High | Complete |
| S-04 — Add fixture catalog and EAN lookup | Implement string-preserving EAN validation (supported lengths/check digits), a fixture catalog adapter, and lookup service. Result: valid fixture EAN returns product name/price; unknown or malformed EAN has distinct errors. | S-02, S-03 | High | Complete |
| S-05 — Implement cart creation and retrieval | Implement temporary cart lifecycle and in-memory cart adapter. Result: create/get a cart without database access. | S-02, S-03 | High | Complete |
| S-06 — Implement cart item operations | Add, remove, and set quantity; resolve product via catalog; validate positive safe-integer quantities and product status. Result: cart mutation rules are tested in isolation. | S-04, S-05 | High | Complete |
| S-07 — Implement price calculations | Calculate line totals and cart total in integer minor units; reject overflow/invalid prices; define deterministic rounding policy (no floating-point arithmetic). Result: identical inputs always produce identical totals. | S-02, S-06 | High | Complete |
| S-08 — Add checkout validation and price recheck | Before order creation, reload each cart product from catalog, detect removed/disabled items or changed prices, and return a reviewable conflict. Result: checkout never silently charges a stale cart price. | S-04, S-06, S-07 | High | Complete |
| S-09 — Implement order creation | Validate customer and employee references, non-empty cart and checkout snapshot; create pending-payment order and immutable item snapshots. Result: in-memory order can be retrieved with its items and totals. | S-02, S-03, S-08 | High | Complete |
| S-10 — Implement payment state machine | Define allowed transitions and idempotent payment recording for cash/card. Cash becomes paid only after cashier confirmation; card statuses come from provider outcomes. Result: illegal transitions are rejected and repeated confirmations do not double-pay. | S-02, S-03, S-09 | High | Complete |
| S-11 — Implement receipt generation/retrieval | Build a structured receipt only after payment succeeds; store through receipt repository. Result: receipt lines and totals match immutable order snapshots. | S-09, S-10, S-03 | High | Complete |
| S-12 — Define inventory event contract and orchestration | Define versioned `SaleCompleted` payload, stable event ID, aggregate/order ID, and idempotency key. Append a deduplicated event after paid sale. Result: Sales has a stable module boundary for Inventory. | S-09, S-10 | High | Complete |
| S-13 — Add Express routes and validation | Implement the endpoints in Section D; parse/validate JSON and map domain errors to responses. Result: router can be mounted in the existing Express app without database access. | S-04–S-12 as needed | High | Complete |
| S-14 — Add API and use-case tests | Cover business and HTTP behavior using in-memory adapters and fake payment/inventory ports. Result: requirements in Section G run without PostgreSQL. | S-04–S-13 | High | Complete (36 server tests pass across modules, including module integration) |
| S-15 — Specify PostgreSQL mapping and constraints | Document/schema design for orders, items, payments, receipts, catalog replica, idempotency, outbox, and indexes. Result: persistence contract ready when PostgreSQL is available. See [sales-postgres-contract.md](sales-postgres-contract.md). | S-02, S-03, S-09–S-12 | Medium | Complete |
| S-16 — Implement PostgreSQL repositories and migrations | Replace mock adapters with Sales-database repositories; enforce transactional order/payment/receipt/outbox writes and uniqueness constraints. Result: durable behavior matches service contracts. | S-15 and PostgreSQL availability | High | Complete in repository (carts stay in memory) |
| S-17 — Implement durable outbox dispatcher | Claim, publish, retry with backoff, and mark outbox events; preserve event identity on retries. Result: failed delivery remains recoverable after process restart. | S-12, S-16, Inventory event contract | High | Complete in repository |
| S-18 — Connect Inventory adapter | Deliver completed sale event to the Inventory module over its agreed in-process module interface; define acknowledgement/failure behavior. Result: stock deduction is eventually applied once per sale. | S-17 and Inventory module interface | High | Complete in repository (stock is also reserved at checkout) |
| S-19 — Connect Employees identity/authorization | Use the shared request context and RBAC middleware for Sales endpoint permissions; resolve employee identity only from trusted auth context. Employee-owned role grants and live identity resolution remain to be connected. | S-09; shared auth contract; Employees module | Medium | In progress (trusted employee ID and RBAC are wired; persistent Employee resolver remains) |
| S-20 — Integrate card provider | Implement provider adapter, initiation/callback or webhook validation, mapping to payment transitions, and reconciliation behavior. Result: card outcome is recorded without card data entering Sales. | S-10; provider contract/credentials | Medium | Not started |

### Suggested implementation order

1. Complete S-01 through S-04 to establish contracts and product lookup.
2. Complete S-05 through S-08 for a usable, tested checkout cart.
3. Complete S-09 through S-12 for order, payment, receipt, and inventory-event business flow.
4. Complete S-13 and S-14 so all work is callable and independently verified over HTTP.
5. Complete S-15 while database schema decisions are being aligned; implement S-16 and S-17 once PostgreSQL is available.
6. Connect the Inventory, Employees, and card adapters in S-18 through S-20 when their contracts and environments are ready.

S-18, S-19, and S-20 are separate adapter workstreams once their prerequisites exist. The in-memory implementation is a development tool and must not be described as durable or production-ready.

### Major feature acceptance criteria

- **Lookup/cart:** EANs retain leading zeros; malformed and unknown EANs return distinct errors; quantities are positive integers; line/cart totals use minor units; invalid mutations leave the cart unchanged.
- **Checkout/order:** empty carts cannot be checked out; current catalog state and price are rechecked; changed prices require cashier review; order captures customer/employee IDs and immutable item name/EAN/unit-price/quantity/line-total snapshots; repeated checkout with the same idempotency key returns the original result.
- **Payment:** cash is not paid until confirmed; card results only come from the provider adapter; invalid transitions fail; no PAN, CVV, PIN, or magnetic-stripe data is accepted or stored; duplicate confirmation does not create another payment.
- **Receipt:** only a successfully paid sale has a completed receipt; receipt totals reconcile to order/payment; retrieval is by sale/order and does not regenerate different historical prices.
- **Inventory:** one stable completion event is produced per paid order; retry retains its event ID; Inventory can deduplicate by that ID/order ID. Durable eventual delivery is accepted only after the PostgreSQL outbox and dispatcher are implemented.
- **API:** all routes validate input and return consistent JSON error bodies; tests exercise routes with in-memory dependencies; no route or controller accesses database clients directly.

## C. Suggested backend architecture

```text
backend/src/modules/sales/
  domain/
    models.ts                 # Product, Cart, Order, Payment, Receipt types
    errors.ts                 # NotFound, Validation, Conflict, InvalidTransition
    money.ts                  # minor-unit operations and overflow checks
    ean.ts                    # EAN validation/check digit rules
    state-machine.ts          # order/payment transition rules
  application/
    ports.ts                  # repository, provider, event and clock interfaces
    product-lookup.service.ts
    cart.service.ts
    checkout.service.ts
    payment.service.ts
    receipt.service.ts
    sale-completion.service.ts
  infrastructure/
    memory/                   # fixtures and in-memory repository adapters
    postgres/                 # future Sales DB adapters and migrations
    inventory/                # future in-process Inventory module adapter
    payments/                 # fake and future card provider adapters
  http/
    sales.routes.ts           # Express route registration only
    controllers/              # HTTP-to-use-case mapping
    validation/               # request schemas/parsers
    error-handler.ts          # domain errors to HTTP JSON
  composition.ts              # wires interfaces to selected adapters
  index.ts                    # module router export
backend/tests/
  domain/
  application/
  http/
```

The exact validation library is an implementation choice; it is not an architectural dependency in this plan. Keep validation at the HTTP boundary for malformed requests and in the domain/application layer for invariants, since non-HTTP callers must also be safe. Controllers should be thin. Services contain use-case coordination, while pure domain functions handle deterministic calculations and transitions. Repository interfaces describe operations and consistency expectations, not SQL. Mock adapters should be explicitly labeled non-durable.

## D. API design

All endpoints return JSON with the shared success envelope `{ "data": ... }` and the shared error envelope containing `code`, safe `message`, `requestId`, and optional validation `details`. IDs are opaque strings. Requests that create or finalize a sale accept an `Idempotency-Key` header scoped to the authenticated employee and operation. Common statuses are `400` malformed JSON, `401` missing/invalid session, `403` missing permission, `404` unknown resource/product, `409` state/price/idempotency conflict, `415` unsupported body media type, `422` invalid fields or domain values, and `503` unavailable dependency. Employee identity is read only from shared authenticated request context, never caller-provided body fields.

All Sales routes require a valid session and a module-defined permission: `sales.catalog.read`, `sales.carts.manage`, `sales.orders.create`, `sales.orders.read`, `sales.payments.cash.confirm`, `sales.payments.card.initiate`, or `sales.receipts.read`. The Employees module must assign those permissions. Until its auth resolver is integrated, protected Sales requests return `401`.

| Method and URL | Purpose / expected request | Access | Expected response | Relevant errors |
|---|---|---|---|---|
| `GET /api/sales/products/{ean}` | Lookup replicated catalog by EAN. No body. EAN path value is kept as a string. | `sales.catalog.read` | `200 { "data": { "product": { ... } } }` | `404 PRODUCT_NOT_FOUND`, `422 INVALID_EAN` |
| `POST /api/sales/carts` | Create temporary cart. Optional `{ "customerId": "..." }` may associate a customer early. | `sales.carts.manage` | `201 { "data": { "cart": { ... } } }` | `422 VALIDATION_FAILED` |
| `GET /api/sales/carts/{cartId}` | Retrieve active cart. | `sales.carts.manage` | `200 { "data": { "cart": { ... } } }` | `404 CART_NOT_FOUND`, `409 CART_EXPIRED` |
| `POST /api/sales/carts/{cartId}/items` | Add or increment product: `{ "ean": "...", "quantity": 1 }`. | `sales.carts.manage` | `200 { "data": { "cart": { ... } } }` | `404 CART_NOT_FOUND`/`PRODUCT_NOT_FOUND`, `409 CART_NOT_EDITABLE`, `422 INVALID_EAN`/`INVALID_QUANTITY` |
| `PUT /api/sales/carts/{cartId}/items/{ean}` | Set quantity: `{ "quantity": 2 }`. Quantity must be positive; use DELETE to remove. | `sales.carts.manage` | `200 { "data": { "cart": { ... } } }` | `404 CART_NOT_FOUND`/`CART_ITEM_NOT_FOUND`, `409 CART_NOT_EDITABLE`, `422 INVALID_QUANTITY` |
| `DELETE /api/sales/carts/{cartId}/items/{ean}` | Remove an item. | `sales.carts.manage` | `200 { "data": { "cart": { ... } } }` | `404 CART_NOT_FOUND`/`CART_ITEM_NOT_FOUND`, `409 CART_NOT_EDITABLE` |
| `POST /api/sales/carts/:cartId/refresh-prices` | Move all lines to current prices after `409 PRICE_CHANGED`. | `sales.carts.manage` | `200 { "data": { "cart": { ... } } }` | `404 CART_NOT_FOUND`, `409 CART_NOT_EDITABLE`/`PRODUCT_INACTIVE` |
| `POST /api/sales/orders/:orderId/cancel` | Cancel an unpaid order. Unpaid orders are also cancelled automatically after 24 hours. | `sales.orders.create` | `200 { "data": { "order": { ... } } }` | `404 ORDER_NOT_FOUND`, `409 ORDER_NOT_CANCELLABLE`/`PAYMENT_IN_PROGRESS` |
| `POST /api/sales/orders` | Checkout: `{ "cartId": "...", "customerId": "..." }`. Employee ID comes from trusted application authentication context. Requires `Idempotency-Key`. | `sales.orders.create` | `201 { "data": { "order": { ... } } }` | `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `404 CART_NOT_FOUND`, `409 EMPTY_CART`/`PRICE_CHANGED`, `422 VALIDATION_FAILED` |
| `GET /api/sales/orders/{orderId}` | Retrieve order, item snapshots, totals, and lifecycle status. | `sales.orders.read` | `200 { "data": { "order": { ... } } }` | `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND` |
| `POST /api/sales/orders/{orderId}/payments/cash/confirm` | Cashier confirms receipt of cash. `{ "amountReceivedMinor": 2500 }`; change is calculated by service. Requires idempotency key. | `sales.payments.cash.confirm` | `201 { "data": { "payment": { ... }, "receipt": { ... }, "orderStatus": "completed" } }` | `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `409 PAYMENT_ALREADY_FINAL`, `422 INSUFFICIENT_CASH` |
| `POST /api/sales/orders/{orderId}/payments/card` | Begin card payment using provider adapter. Request contains no card details, optionally a provider-safe terminal/session token. Requires idempotency key. | `sales.payments.card.initiate` | `202 { "data": { "payment": { ... } } }` | `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `409 ORDER_NOT_PAYABLE`, `503 PAYMENT_PROVIDER_UNAVAILABLE` |
| `POST /api/sales/payment-events/{provider}` | Future provider callback/webhook endpoint. Provider-authenticated event ID and outcome only; exact body is provider contract-specific. | Provider signature | `200 { "data": { "accepted": true } }` when implemented | `400 INVALID_EVENT`, `401 INVALID_PROVIDER_SIGNATURE`, `409 EVENT_CONFLICT` |
| `GET /api/sales/orders/{orderId}/receipt` | Retrieve completed receipt. | `sales.receipts.read` | `200 { "data": { "receipt": { ... } } }` | `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`/`RECEIPT_NOT_FOUND`, `409 SALE_NOT_COMPLETED` |

The card initiation and callback routes are contract placeholders until a provider is selected. Do not accept raw card number, CVV, PIN, or track data in either route. Customer search/management is outside this module; the API accepts a customer reference supplied by the application.

## E. Data models and TypeScript interfaces

These are conceptual contracts, not implementation code. IDs may be branded strings later. Database timestamps should be stored in UTC. Persisted order-item fields are snapshots so future catalog changes do not rewrite old receipts.

```ts
type Id = string;
type CurrencyCode = string; // ISO 4217, e.g. "EUR"
type MinorUnits = number;   // non-negative safe integer; map explicitly to PostgreSQL

interface Product {
  ean: string;
  name: string;
  unitPriceMinor: MinorUnits;
  currency: CurrencyCode;
  active: boolean;
  catalogUpdatedAt?: string;
}

interface CartItem {
  ean: string;
  productName: string;
  quantity: number;
  unitPriceMinor: MinorUnits;
  lineTotalMinor: MinorUnits;
}
interface ShoppingCart {
  id: Id;
  customerId?: Id;
  status: "open" | "checked_out" | "expired";
  items: CartItem[];
  currency: CurrencyCode;
  totalMinor: MinorUnits;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

interface OrderItem {
  id: Id;
  orderId: Id;
  productEan: string;
  productName: string;      // checkout-time snapshot
  quantity: number;
  unitPriceMinor: MinorUnits;
  lineTotalMinor: MinorUnits;
}
type OrderStatus = "pending_payment" | "paid" | "completed" | "cancelled" | "refund_pending" | "refunded";
interface CustomerOrder {
  id: Id;
  customerId: Id;
  employeeId: Id;
  status: OrderStatus;
  items: OrderItem[];
  currency: CurrencyCode;
  subtotalMinor: MinorUnits;
  totalMinor: MinorUnits;
  idempotencyKey: string;
  createdAt: string;
  paidAt?: string;
  completedAt?: string;
}

type PaymentMethod = "cash" | "card";
type PaymentStatus = "pending" | "processing" | "succeeded" | "failed" | "cancelled" | "refunded";
interface Payment {
  id: Id;
  orderId: Id;
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: MinorUnits;
  currency: CurrencyCode;
  providerReference?: string; // opaque reference only; never card data
  amountReceivedMinor?: MinorUnits; // cash tender only
  changeMinor?: MinorUnits;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
}

interface Receipt {
  id: Id;
  orderId: Id;
  paymentId: Id;
  receiptNumber: string;
  issuedAt: string;
  customerId: Id;
  employeeId: Id;
  currency: CurrencyCode;
  items: Array<Pick<OrderItem, "productEan" | "productName" | "quantity" | "unitPriceMinor" | "lineTotalMinor">>;
  totalMinor: MinorUnits;
  paymentMethod: PaymentMethod;
}

interface SaleEmployeeReference {
  employeeId: Id;
  // Optional minimal audit snapshot only if project policy requires it.
  displayNameSnapshot?: string;
}
```

Cart records may be ephemeral; orders, items, payments, receipts, idempotency records, and outbox events must be durable in the Sales database for production. Customer and employee names/contact details are not copied by default; IDs provide the association. Add a minimal employee snapshot only if audit requirements establish a need. Discounts, tax, returns, and multiple currencies are not specified; model them only after product/business rules are agreed rather than silently assuming them.

### Repository and integration contracts

- `ProductCatalogRepository`: `findByEan(ean): Product | null`; read-only and backed by the replicated catalog.
- `CartRepository`: `create`, `findById`, `save`, `delete/expire`; memory implementation first.
- `OrderRepository`: create order and item snapshots, fetch order, look up by idempotency key. Production `create` must be atomic.
- `PaymentRepository`: create/find/update payment, enforce provider-event/idempotency uniqueness; payment and order update must share an appropriate transaction.
- `ReceiptRepository`: create once per completed sale and find by order ID.
- `OutboxRepository`: append event in the same DB transaction as marking the sale paid/completed; claim/retry/mark delivered later.
- `CardPaymentProvider`: initiate/lookup/cancel using opaque provider references; provider responses must not expose sensitive card data.
- `InventorySalesPort`: deliver `SaleCompleted` with event ID, order ID, sold EAN/quantity lines, and sale time; Inventory acknowledges/deduplicates. No Inventory database repository belongs in Sales.

## F. Business logic and validation

### Product lookup and EAN

- Accept EAN as a string and preserve leading zeros. Reject whitespace-only, non-digit, and unsupported lengths. For EAN-8/EAN-13, validate the check digit; document if UPC-A is normalized to an EAN-13 representation before accepting it.
- Lookup only the replicated, read-only Sales catalog. Distinguish invalid syntax/check digit from a valid but unknown EAN. Inactive/unavailable catalog products cannot be added or checked out.
- Catalog replication freshness is operational metadata; checkout still rechecks the catalog and records the exact product name/price snapshot used.

### Quantities and totals

- Quantity is a positive safe integer with a documented upper bound that avoids unrealistic orders and arithmetic overflow. Reject zero, negative, fractional, NaN, and excessively large values.
- Each cart has one currency unless multi-currency is explicitly introduced. Reject a product with a conflicting currency.
- Use integer minor units throughout, validate prices are non-negative safe integers, and check multiplication/addition overflow. Do not use JavaScript floating-point currency math.
- `lineTotal = quantity × unitPriceMinor`; cart/order total is the sum of line totals. If discounts/tax are added later, define rounding and snapshot fields explicitly.
- Failed cart mutations do not partially change state. Updating an existing EAN's quantity follows one documented rule: `POST` increments and `PUT` replaces.

### Checkout, orders, and duplicate requests

- Require a non-empty open cart, customer reference, and authenticated employee reference. Employee identity comes from trusted auth/application context rather than a caller-controlled `employeeId` body field.
- Re-read every EAN through the catalog. If an item disappeared/became inactive or price changed, return a conflict containing enough safe information for cashier review; do not silently substitute or charge a changed total.
- Snapshot product EAN/name/unit price/quantity/line total, customer ID, employee ID, currency, and total into the order. The catalog can change afterward without affecting historical sales.
- Use `Idempotency-Key` for checkout and payment actions. Store key + operation scope + request hash + result. Repeating the same key and payload returns the original result; reusing the key with a different payload is a `409` conflict. PostgreSQL uniqueness constraints enforce this across processes.
- Production order and item creation must be one Sales DB transaction. A duplicate order must not create duplicate items or inventory events.

### Payments and order lifecycle

- Recommended lifecycle: `pending_payment` → `paid` → `completed`; a payment failure leaves the order `pending_payment` so the cashier may retry according to policy; cancellation/refund are explicit transitions. An order is `completed` only after successful payment and receipt/outbox creation are committed according to the agreed transaction boundary.
- Cash: cashier-confirmation action records tender amount, requires tender ≥ order total, calculates change, and marks payment succeeded once. Do not treat order creation as cash confirmation.
- Card: Sales stores only method, amount, status, opaque provider reference, and provider event/reference identifiers. Never store PAN, CVV, PIN, magnetic stripe, or cardholder authentication secrets. Card success/failure comes from the trusted provider adapter/callback; validate callback authenticity and deduplicate provider event IDs.
- Permit at most one successful payment for an order unless a deliberate split-tender policy is later specified. Prevent concurrent attempts from making the payable balance negative or charging twice.

### Receipts and inventory saga/outbox

- Generate receipt from immutable order snapshots and successful payment. Enforce one receipt per sale/order (or unique receipt number); repeat retrieval returns the same receipt. Do not expose a completed receipt for unpaid/failed sales.
- Treat successful payment/order completion as the Sales local step of a cross-database workflow. In the same Sales DB transaction, persist paid/completed state, payment, receipt, and an outbox event (final exact transaction grouping depends on schema and payment-provider flow).
- An outbox event contains stable event ID, event type/version, order ID, and EAN/quantity lines, never mutable catalog prices as inventory instructions. Inventory deduplicates on event ID or order ID and applies each deduction once.
- The dispatcher retries transient failures with bounded backoff and observable attempt/error metadata. Do not mark an event delivered before Inventory acknowledges it. Poison/permanent failures need an operator-visible status and replay procedure. A process-local queue or in-memory repository cannot provide these guarantees.
- Saga compensation is business-specific: if payment succeeds but inventory delivery is delayed, retry the deduction and surface the sale as paid with pending inventory delivery; do not automatically refund solely because Inventory is temporarily unavailable. Define refund/void compensation with business owners before implementing it.

## G. Testing strategy

Use unit tests for pure domain rules and application tests with in-memory repositories/fake ports. HTTP tests mount the Express router with the same in-memory composition. Keep fixtures deterministic with injected clock and ID generation. Tests do not require PostgreSQL; later add repository integration tests against PostgreSQL when available.

| Area | Independent tests |
|---|---|
| EAN/product lookup | Valid EAN-8/EAN-13 including leading zeroes; invalid character/length/check digit; unknown valid EAN; inactive product; catalog outage mapping. |
| Cart operations | Create/get; add/increment; replace quantity; remove; duplicate line behavior; unknown product; invalid cart state; mutation rollback on error. |
| Pricing | Multiple line totals and basket sum; zero/negative/unsafe price; fractional/zero/negative/oversized quantity; arithmetic overflow; currency mismatch. |
| Checkout/order | Empty cart; missing customer/employee; product removed or price changed between add and checkout; immutable snapshots; correct totals; same idempotency key replay and mismatched-payload conflict. |
| Payment | Cash confirmation only; insufficient tender; change calculation; successful/failed card mock results; illegal state transitions; repeated confirmation/provider event; one successful payment rule; no sensitive card fields in accepted DTOs/loggable models. |
| Receipt | Receipt only for paid order; lines and total match order snapshots; same receipt on repeat; unknown receipt/order; unpaid sale rejected. |
| Inventory coordination | Event emitted after completion; event includes right EAN/quantities; stable event ID; duplicate/retry behavior; temporary failure preserves retryable status. Durable restart guarantees await PostgreSQL integration tests. |
| HTTP/error mapping | Endpoint happy paths; malformed JSON/body; 400/404/409/422/503 mappings; stable error shape; employee ID sourced from auth context; no database access in controller tests. |

Do not treat mock tests as proof of DB transaction isolation, unique constraints, durable outbox behavior, or exactly-once inventory effects. Later integration tests should verify atomic commits, restart recovery, concurrent idempotent requests, and outbox retry against real PostgreSQL and the Inventory adapter.

## H. Integration work to postpone

| Dependency | Wait for | Preparation that can be completed now |
|---|---|---|
| PostgreSQL / Sales database | Schema and migrations, query/transaction implementation, unique constraints, connection and operational configuration, persistent carts if desired, durable idempotency and outbox. | Finalize repository interfaces, transaction boundaries, schema mapping in S-15, mock adapter contract tests, and decisions on numeric representation/indexes. No reliable persistence or outbox delivery can be claimed before this. |
| Inventory module | Agreed in-process module contract, acknowledgement and deduplication semantics, retry/error behavior, and ownership of stock deduction. | Define versioned `SaleCompleted` event and fake adapter. Sales calls an application port only; it must not connect to Inventory's database. Once Inventory exists, wire an adapter and coordinate the outbox dispatcher. |
| Employees module/authentication | Trusted employee identity and permissions contract, register/cash-confirm permission policy, and employee ID stability. | Store only an employee reference in domain contracts; design service methods to receive authenticated actor context; use test actor fixtures. Do not build employee lookup/account management here. |
| External card provider | Provider and terminal/API choice, credentials, callback signature rules, reconciliation and refund policy, and compliance review. | Define `CardPaymentProvider`, status mapping, idempotency handling, and fake provider. Real card details are handled by provider-controlled terminal/hosted flow; Sales accepts opaque references and statuses only. |
| Frontend | No backend implementation should wait for UI. UI workflow choices may refine ergonomics. | Publish endpoint and error contracts; test JSON API with HTTP tests/manual API client. No React pages, barcode UI, printing UI, or frontend state management are part of this plan. |

## Explicitly out of scope for this roadmap

Inventory stock logic, supplier/supply-order functionality, employee/account/permission management, customer management, frontend work, card-provider selection, receipt printing/PDF generation, refunds/returns, discounts, promotions, and tax rules are not designed here beyond the minimum Sales integration contracts noted above.
