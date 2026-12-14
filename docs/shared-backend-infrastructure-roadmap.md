# Bean Counter — Shared Backend Infrastructure Roadmap

## Purpose and scope

This roadmap defines the reusable backend foundation for the Employees, Inventory, and Sales modules. It follows the project’s modular monolith architecture: one Node.js/Express application exposes REST/JSON APIs and coordinates module use cases, while module boundaries keep business rules and data ownership separate. The React frontend communicates only with the backend; it never connects to a database.

The initial work should be runnable and testable without PostgreSQL or the frontend. Interfaces, in-memory test doubles, and dependency injection make that possible. PostgreSQL-specific connection code, persistent session storage, and production deployment are later integration work. This document plans infrastructure only; it does not define employee, inventory, or sales business behavior.

At the start of this roadmap the repository had a small JavaScript Express entry point in `server/index.js`. The initial migration now uses `server/src/app.ts` and `server/src/main.ts`; the frontend remains independently built and is optionally served by the backend bootstrap for the existing production flow.

Implementation is underway in the `feat/shared-backend-infrastructure` worktree. The task table below records current status; I-19 remains open for middleware and routing tests, and I-21 waits for PostgreSQL provisioning.

## Guiding decisions

- Keep one modular monolith with three separately owned functional modules; do not introduce microservices.
- Keep database access behind the backend application and each module’s own persistence adapter. The backend may coordinate module operations through explicit application interfaces, but one module must not query another module’s database directly.
- Keep Employees, Inventory, and Sales route groups independently mountable under `/api/employees`, `/api/inventory`, and `/api/sales`.
- Use secure server-side sessions. The browser receives only an opaque, protected session cookie; session state belongs on the server. An in-memory session store is suitable only for local development and tests.
- Use RBAC enforcement in shared middleware, while the Employee module owns employee, role, and permission assignment data.
- Keep secrets and environment-specific values out of source control. Avoid logging credentials, session identifiers, or payment data.
- Do not select an API documentation or logging package until the team has compared a lightweight option with maintaining the conventions directly.

## A. Infrastructure feature breakdown

| Feature | Purpose and initial implementation | Why shared | PostgreSQL independent? | Frontend independent? |
|---|---|---|---|---|
| Application skeleton and composition | TypeScript project configuration, source layout, app factory, server bootstrap, environment selection, and module registration. | Gives all modules one consistent runtime and composition point. | Yes. | Yes. |
| Configuration | Parse and validate environment settings into a typed immutable configuration object. Include port, environment, session/security settings, and optional per-database placeholders. | Prevents modules from interpreting environment variables differently. | Yes; database values remain optional until a database adapter is enabled. | Yes. |
| HTTP middleware foundation | JSON parsing with size limits, request IDs, request logging, security headers/TLS deployment assumptions, and consistent response conventions. | Every module receives the same request lifecycle and operational behavior. | Yes. | Yes. |
| Error handling | Typed application errors, HTTP status mapping, safe JSON error envelope, not-found handler, and final Express error middleware. | All module errors need stable external behavior without leaking internals. | Yes. | Yes. |
| Validation boundary | Reusable request validation contract and helpers for parsing params, query strings, and JSON bodies. Module schemas remain module-owned. | Consistent malformed-input handling and error reporting across route groups. | Yes. | Yes. |
| Routing and module registration | Version/prefix convention, route registry, health endpoint, and module router mounting. | Modules can be added without editing unrelated module internals. | Yes. | Yes. |
| Authentication/session mechanism | Authenticated-user request context, session store interface, session validation middleware, and login/logout integration ports. Employee credential verification and account lifecycle remain in Employees. | All modules need the same trusted identity and session lifecycle. | Mechanism is yes; durable PostgreSQL-backed session storage waits for PostgreSQL. | Yes. |
| Authorization/RBAC mechanism | Shared role/permission types and middleware factories for role and permission checks. Each module declares the permissions its routes require. | Avoids duplicated, inconsistent enforcement. The Employee module remains the source of role assignment policy. | Yes. | Yes. |
| Logging | Structured application logger interface, request/error/security event conventions, redaction rules, and injectable test logger. | Enables consistent diagnosis and audit-relevant security signals across modules. | Yes. | Yes. |
| API documentation convention | A tool-neutral endpoint description template and a place to collect module API contracts. Select a generator later if useful. | Consumers need a consistent contract regardless of module. | Yes. | Yes. |
| Test foundation | Unit and HTTP integration conventions, app factory injection, fake session store/logger/config, and test environment rules. | Lets shared mechanisms and module routers be verified without external systems. | Yes for unit and mocked HTTP tests; real database adapter tests wait. | Yes. |
| Database/session adapter seams | Define typed connection and session-store ports, readiness behavior, and module-owned repository boundaries. | Prepares later PostgreSQL integration without importing a driver into shared HTTP logic. | Interfaces are yes; actual adapters and persistence tests wait. | Yes. |

## B. Actionable development tasks

Task status is updated as work lands: **Completed**, **In progress**, **Not started**, or **Waiting** for an external dependency. Dependencies refer to task IDs in this table. A task may be split further into small pull requests while keeping its acceptance criteria intact.

| ID / task | Description and expected result | Dependencies | Priority | Status | Acceptance criteria |
|---|---|---|---|---|---|
| I-01 — Agree source and module boundaries | Establish `server/src` as the TypeScript backend root and record dependency direction: HTTP → application/module interfaces → module adapters. Keep module-owned code in its own folder. Result: contributors know where shared and module code belongs. | None | High | Completed | A short boundary note exists; shared infrastructure imports no Sales/Inventory/Employees business implementation; module folders are independently mountable. |
| I-02 — Configure TypeScript backend build | Add backend TypeScript compiler settings, source/output paths, Node module conventions, and separate build/start scripts without changing frontend behavior unnecessarily. Result: backend source can be type-checked and built independently. | I-01 | High | Completed | TypeScript strictness is documented; build output is separate from source; the existing frontend scripts remain usable; a minimal typed backend entry compiles. |
| I-03 — Define typed environment configuration | Implement a single config loader for `NODE_ENV`, `PORT`, session settings, security options, and optional Employees/Inventory/Sales DB placeholders. Result: app code receives a validated config object rather than reading `process.env` throughout. | I-02 | High | Completed | Invalid port/environment/session settings fail at startup with a safe actionable message; absent database settings do not block mock-only startup; secrets are never printed. |
| I-04 — Separate application factory from server bootstrap | Create `createApp(dependencies)` that returns an Express app without listening, and a bootstrap that loads config, composes dependencies, then calls `listen`. Result: tests can mount the app without opening a port. | I-02, I-03 | High | Completed | Importing the app has no listening or database side effect; bootstrap owns process startup; app factory accepts injectable dependencies. |
| I-05 — Establish shared types and ID conventions | Define request context, actor/user identifiers, module names, role/permission string conventions, and common result/error types. Result: modules share stable infrastructure contracts. | I-01, I-02 | High | Completed | Types are infrastructure-neutral; no module business entities are placed in shared types; type names and casing conventions are documented. |
| I-06 — Add request parsing and request context middleware | Configure JSON parsing with a documented size limit, reject unsupported content types where appropriate, and attach/request a correlation ID. Result: all requests enter modules with consistent parsing and trace context. | I-04, I-05 | High | Completed | Valid JSON is available to routes; malformed JSON maps to the shared client error; oversized bodies are rejected; request ID is returned and available to logs. |
| I-07 — Define application error model and safe error middleware | Add base `AppError` and relevant validation, authentication, authorization, not-found, conflict, and dependency errors; map known errors to status codes and unknown errors to generic 500. Result: one safe JSON error format. | I-05, I-06 | High | Completed | Known errors produce stable status/code/message/request ID; unknown errors return no stack, SQL, secrets, or internal message; server-side logger receives diagnostic details. |
| I-08 — Add not-found and health routes | Mount a predictable health route and a final unmatched-route handler after module routes. Health should report process readiness without requiring unconfigured databases in mock mode. | I-04, I-07 | High | Completed | Unknown paths return the common 404 envelope; health response is JSON; current `/api/health` is process liveness only and does not claim database readiness. |
| I-09 — Create module route registry | Register independent routers under `/api/employees`, `/api/inventory`, and `/api/sales`; support a module being disabled or represented by a minimal placeholder router during staged development. | I-04, I-05, I-08 | High | Completed | Each module router can be mounted through composition; adding a module route does not require editing another module; route mounting order is explicit and covered by tests. |
| I-10 — Define validation middleware contract | Provide a reusable adapter around route-owned validators for params, query, and body. Preserve module ownership of schemas and return field-level safe validation details. | I-05, I-07 | High | Completed | Invalid input returns consistent 422 responses; `validatedHandler` gives module handlers typed parsed inputs; validators are independent of Express schemas. |
| I-11 — Define logging interface and redaction rules | Specify structured logger methods and fields, levels, request completion fields, error fields, and security events; provide a console implementation for development and a recording fake for tests. | I-05, I-06 | High | Completed | Request and error logs include request ID, method, path template where available, status, duration, and safe actor ID; passwords, cookies/session IDs, auth headers, payment data, and request bodies are redacted/omitted by default. |
| I-12 — Add request logging and security event hooks | Add request completion logging plus shared helpers for login failures, denied access, invalid session, and other relevant security events. Avoid logging every sensitive payload. | I-11, I-06, I-07 | Medium | Completed | Logging is injectable; denied access, missing/invalid sessions, and logout can emit structured security records; sensitive fields are redacted. |
| I-13 — Define session store and authentication contracts | Define `SessionStore` operations and session/user context types, plus an authentication resolver boundary that can validate a session and return trusted user/role/permission context. Do not implement employee credential management. | I-05, I-03 | High | Completed | Contract supports create/read/rotate/destroy/expiry semantics; only opaque cookie tokens cross the browser boundary and only token digests are stored; fake store is injectable; no PostgreSQL dependency is introduced. |
| I-14 — Implement authentication middleware and session cookie policy | Enforce valid server-side session for protected routes, attach immutable actor context, and define secure cookie options (HttpOnly, Secure in production, SameSite, path, expiry; TLS termination/proxy trust configured deliberately). | I-13, I-07, I-11 | High | Completed | Missing/expired/invalid sessions return 401; context cannot come from caller-supplied identity headers/body; cookie contains no roles or personal data; production refuses insecure cookie configuration. |
| I-15 — Add login/logout integration points | Define the controller/service boundary for Employee-owned credential verification and shared session creation/rotation/destruction. Do not add employee login business logic here. | I-13, I-14 | Medium | Completed | Verified identity can establish/rotate a session; logout invalidates server-side state and clears cookie; no employee credentials are handled here. |
| I-16 — Define RBAC conventions and authorization middleware | Define role identifiers for Database Administrator, Customer Support, Sales Manager, Warehouse Employee, and Cashier; define permission string format and `requireRoles`/`requirePermissions` middleware. | I-05, I-14 | High | Completed | Anonymous requests are handled by authentication first; authenticated but insufficient context receives 403; a module can declare permissions without modifying shared middleware; role assignment remains Employee-owned. |
| I-17 — Define API response and endpoint documentation conventions | Document JSON success/error envelopes, naming, pagination placeholders if needed, endpoint template, and authentication/permission annotations. Evaluate a documentation generator only when module endpoints are known. | I-07, I-09, I-10 | Medium | Completed | `docs/backend-api-conventions.md` documents method, path, params, body, responses, errors, auth, permissions, and examples; examples match shared response behavior. |
| I-18 — Establish test setup and shared fakes | Select a test runner only after checking existing project constraints; configure unit and HTTP tests, test config, fake logger/session store, and dependency injection conventions. Avoid requiring PostgreSQL or frontend build. | I-02, I-04, I-11, I-13 | High | Completed | Node's built-in test runner is invoked through `tsx`; app factory and test config/fakes can be used without listening, PostgreSQL, frontend, or secrets. |
| I-19 — Cover shared middleware and routing with tests | Add focused tests for app initialization, parser, request logging/redaction, errors, 404, validation, authentication, authorization, and route registration. | I-06–I-18 | High | Not started | Each listed behavior has deterministic unit or HTTP coverage; tests use injected dependencies; no live PostgreSQL or frontend is needed. |
| I-20 — Specify PostgreSQL adapter and connection readiness seam | Document per-database connection configuration placeholders and a module-owned repository/connection factory boundary. Decide how startup/readiness behaves when a configured DB is unavailable. | I-03, I-05, I-13 | Medium | Completed | Separate DB placeholders are typed; persistence remains module-owned; mock-only startup is independent; current health route is explicitly liveness and cannot imply DB connectivity. |
| I-21 — Add PostgreSQL repositories and persistent session store | Later implementation of per-module adapters, migrations, connection pools, and durable session store after database provisioning and schema ownership are confirmed. | I-20 and PostgreSQL availability | High | Waiting | Each module accesses only its owned database; session expiry/revocation survives process restart; integration tests cover connection failure and session persistence. |
| I-22 — Prepare production deployment and TLS behavior | Document runtime process, environment injection, trusted proxy/TLS termination, secure cookie behavior, health/readiness endpoints, and log collection contract. Deploy only when hosting is selected. | I-03, I-08, I-11, I-14 | Medium | In progress | A local development Dockerfile is available; production config refuses unsafe session settings; TLS termination and trusted proxy behavior are documented; production deployment and a separate readiness check await hosting selection. |

### Suggested implementation order

1. Establish boundaries and TypeScript build: I-01 through I-05.
2. Make an independently testable Express app: I-06 through I-10.
3. Add logging, sessions, and access control: I-11 through I-16.
4. Publish endpoint and testing conventions: I-17 through I-19.
5. Prepare database adapter seams, then wait for provisioning before persistence work: I-20, followed later by I-21.
6. Complete production runtime and TLS integration once hosting is known: I-22.

I-13 to I-16 can proceed with fake identities and an in-memory session store. That enables all module APIs to test protected routes before Employee login or PostgreSQL storage exists. Such a store is not suitable for a multi-instance or production deployment.

## C. Proposed project structure

```text
server/
  src/
    app.ts                         # createApp; middleware and routers only, no listen()
    main.ts                        # production/development bootstrap and listen()
    config/
      env.ts                       # parse/validate process environment
      types.ts                     # AppConfig and database/session config
    http/
      middleware/
        request-context.ts         # request/correlation ID
        request-logger.ts
        security-headers.ts
        json-content-type.ts
        authenticate.ts
        authorize.ts
        validate.ts
        not-found.ts
        error-handler.ts
      sessions/
        cookies.ts
      responses/
        api-error.ts
        api-response.ts
      routes/
        register-routes.ts         # mounts health + module routers
        health.routes.ts
    shared/
      errors/
        app-error.ts
      database/
        database-ports.ts
      auth/
        auth-context.ts
        session-store.ts
        session-service.ts
        session-controller.ts
      authorization/
        roles.ts
        permissions.ts             # shared types/conventions, module permission keys can extend
      logging/
        logger.ts                  # interface and redaction contract
      types/
        identifiers.ts
        express.d.ts               # request context augmentation
    modules/
      employees/
        index.ts                   # module composition + router export
        routes/
      inventory/
        index.ts
        routes/
      sales/
        index.ts
        routes/
  test-support/
    fake-logger.ts
    fake-session-store.ts
    test-config.ts
  tests/
    README.md                      # conventions; coverage remains I-19
  tsconfig.json
```

The exact test-runner folder names can follow the repository’s selected tooling. Shared infrastructure owns contracts and HTTP cross-cutting concerns. Each module owns its route handlers, request schemas, use cases, permission declarations, and persistence adapters. Future database repositories should live inside their owning module (for example `modules/sales/adapters/postgres`), not in a shared repository that knows all schemas.

## D. Architecture and responsibilities

```text
React frontend
      │ HTTPS + JSON; session cookie
      ▼
Express application (shared parsing, request ID, logging, auth, RBAC, errors)
      ├── /api/employees → Employees routes/use cases → Employees DB adapter
      ├── /api/inventory → Inventory routes/use cases → Inventory DB adapter
      └── /api/sales     → Sales routes/use cases     → Sales DB adapter
```

- **Shared application:** owns HTTP setup, configuration, middleware, session/RBAC mechanisms, error mapping, and module composition. It does not own module business rules or SQL schema.
- **Employees module:** owns employee identity records, credential verification/account lifecycle, role assignment, and employee audit records. It returns a trusted identity/authorization context through an agreed interface. Shared middleware enforces that context.
- **Inventory module:** owns product/stock/supplier/order behavior and its database. It declares the permissions needed by its routes and uses shared logging, validation, errors, and auth context.
- **Sales module:** owns order/payment behavior and its database, with the same shared contracts. It does not query Employees or Inventory databases directly.
- **PostgreSQL:** three separate databases remain behind their module adapters. Cross-module coordination occurs through in-process application/service interfaces and explicit contracts, not cross-database queries from route handlers. Exact transaction/distributed workflow behavior belongs to module integration designs.
- **React frontend:** calls REST endpoints over HTTPS using JSON and the session cookie. It does not receive database credentials or connect to a database.

## E. Shared interfaces and contracts

These are illustrative contracts for implementation. Module-specific fields and permission keys should be added at module boundaries, not by turning shared types into business models.

```ts
export type EmployeeRole =
  | "database_administrator"
  | "customer_support"
  | "sales_manager"
  | "warehouse_employee"
  | "cashier";

export type Permission = string & { readonly __permission: unique symbol };

export interface AuthenticatedUserContext {
  userId: string;                  // trusted stable employee identifier
  roles: readonly EmployeeRole[];
  permissions: readonly Permission[];
  sessionIssuedAt: Date;
  sessionExpiresAt: Date;
}

export interface SessionRecord {
  sessionKey: string;               // HMAC digest of the cookie token; never the raw token
  userId: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface SessionStore {
  create(record: SessionRecord): Promise<void>;
  find(sessionKey: string): Promise<SessionRecord | null>;
  rotate(oldSessionKey: string, next: SessionRecord): Promise<void>;
  destroy(sessionKey: string): Promise<void>;
}

export interface AuthContextResolver {
  resolveUser(userId: string): Promise<UserAuthorization | null>;
}

export interface AppConfig {
  environment: "development" | "test" | "production";
  port: number;
  host: string;
  jsonBodyLimit: string;
  trustProxy: boolean;
  session: {
    cookieName: string;
    secret: string;
    maxAgeMs: number;
    secureCookie: boolean;
    sameSite: "lax" | "strict" | "none";
  };
  databases: {
    employees?: DatabaseConfig;
    inventory?: DatabaseConfig;
    sales?: DatabaseConfig;
  };
}

export interface DatabaseConfig {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
}

export interface Logger {
  debug(fields: Record<string, unknown>, message: string): void;
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
  security(fields: Record<string, unknown>, message: string): void;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;               // safe for clients
    requestId: string;
    details?: Array<{ field?: string; issue: string }>;
  };
}

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  modules?: {
    employees?: import("express").Router;
    inventory?: import("express").Router;
    sales?: import("express").Router;
  };
  clientDist?: string;
}
```

`AppError` should carry a stable machine code, safe client message, HTTP status, and optional safe validation details. It must not serialize stack traces or arbitrary causes. The error handler logs the original exception with the request ID, then returns only the public fields. Request typing should add `requestId` and optional `auth` context through Express declaration merging. Role/permission middleware should consume `AuthenticatedUserContext`; route code must not trust role or user identifiers supplied in request data.

The current module composition context also passes a `SessionService`, authentication middleware, and role/permission middleware to each module router. The app factory itself accepts already-composed routers so it remains independent of module construction. The local `InMemorySessionStore` is development/test only, and the production bootstrap refuses to start until a persistent store is supplied.

## F. API conventions

- Prefix module resources with `/api/employees`, `/api/inventory`, or `/api/sales`; use plural nouns and resource identifiers in paths. Use lowercase path segments and avoid verbs except where an explicit action is clearer.
- Use `GET` for reads, `POST` to create or initiate actions, `PUT` for full replacement, and `PATCH` for partial updates. Use `DELETE` only for an explicitly defined deletion/disable action.
- Accept and return JSON. Set `Content-Type: application/json` for JSON bodies; reject malformed JSON consistently. Keep request schemas and response DTOs owned by the module that defines the resource.
- Return `200` for successful reads/updates, `201` for creation (with `Location` where practical), `204` for successful no-content deletion, `400` or `422` for invalid input according to one documented validation policy, `401` for no valid session, `403` for insufficient access, `404` for unknown resources/routes, `409` for state conflicts, and `500` for unexpected failures. Use `503` only for a dependency that is unavailable and whose failure is safe to expose generically.
- Use the shared error envelope shown in Section E. Include a request ID and stable error code; keep internal exception text, SQL, stack traces, and secrets server-side.
- Protected endpoints require a valid server-side session. Public endpoints must be explicitly identified. Each protected route declares required roles or permissions; authentication alone does not grant authorization.
- Session cookie is HttpOnly and Secure in production, with an explicit SameSite policy. TLS must be used for deployed browser traffic. If cookie requests are cross-site, define and test the required CSRF protection and CORS policy before enabling them; do not assume CORS alone prevents CSRF.
- Document each endpoint using the same template: purpose, method/path, path/query parameters, request body, success status/body, error codes/bodies, authentication, required permission, and example. Do not commit to a documentation generator in advance.

Example error response:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "The request contains invalid fields.",
    "requestId": "req_01H...",
    "details": [{ "field": "quantity", "issue": "Must be a positive integer." }]
  }
}
```

## G. Testing strategy

The app factory and injectable dependencies are the key to running tests without a live listener, frontend, or PostgreSQL. Unit tests should cover pure helpers and middleware decisions; HTTP integration tests should send requests through an Express app composed with fake modules, a recording logger, fake auth resolver, and fake session store. The implementation uses Node's built-in test runner so no separate test framework is added; `tsx` is already needed to run TypeScript in development and lets the runner load TypeScript test files.

| Area | Example verification |
|---|---|
| Application initialization | `createApp(testDependencies)` returns an Express app without binding a port or opening a database connection; health route responds with JSON. |
| Request logging | Send a request and assert method, route/path, status, duration, and request ID were recorded; assert cookie, authorization header, password, and body fields are absent/redacted. |
| Error handling | Throw each known `AppError` and verify status/code/message/details; throw an arbitrary error and verify generic 500 with no stack or internal text in the response. |
| Authentication | Missing, malformed, expired, unknown, and revoked session IDs return 401; valid fake session attaches only resolver-provided user context; caller-supplied `userId` is ignored. |
| Authorization | A route with required role/permission permits matching context, returns 403 for a valid user lacking it, and does not treat an unauthenticated request as authorized. |
| Input validation | Valid params/query/body reach the handler in parsed form; malformed JSON and schema violations produce the shared error envelope. |
| Route registration | Assert each module router is mounted at the intended prefix; an unavailable/empty module does not steal another module’s route; unknown routes return 404. |
| Configuration validation | Test valid development/test/production config, invalid port, invalid environment, missing production session secret, unsafe cookie combinations, and absent optional DB settings. Never use real credentials in tests. |
| Middleware order | Verify request ID and logger are present for both successful routes and errors; not-found and error handlers run after module routers. |

Do not treat fake session tests as proof of persistent-session durability or multi-instance behavior. Once PostgreSQL is available, add adapter integration tests for expiry, rotation, revocation, concurrent updates, and restart persistence. Module repository tests belong with each module’s database adapter.

## H. Integration work to postpone

| Workstream | Wait for | Preparation that can be completed now |
|---|---|---|
| PostgreSQL connections and repositories | Database provisioning, ownership/credentials, approved schema and migrations, driver/connection-pool choice, and operational limits. | Typed per-database configuration placeholders, module-owned repository ports, mock adapters, startup/readiness contract, and error mapping for unavailable dependencies. Do not invent connection details. |
| Persistent session storage | PostgreSQL and a decision about which database owns shared session records, schema/migration ownership, retention, and revocation behavior. | `SessionStore` interface, cookie policy, fake/in-memory store for tests, session rotation/expiry semantics, and tests against the interface. In-memory sessions are not production storage. |
| Employee authentication and role assignment | Employee module identity model, credential verification policy, account status lifecycle, and role/permission ownership. | Define auth resolver and login/logout ports; use fake verified users in protected route tests. Do not implement employee records or credentials in shared infrastructure. |
| Frontend integration | Frontend screens and agreed browser origin/session behavior. | Publish REST, error, cookie, CSRF, and permission contracts; exercise API using HTTP tests or a manual client. The frontend is not required for backend development. |
| Production deployment | Hosting/runtime choice, TLS termination, proxy topology, secret injection, logging/monitoring destination, and health-check expectations. | Keep app and server startup separate; configure secure-cookie and trusted-proxy behavior deliberately; document environment contract and readiness semantics. Do not claim HTTPS merely because Express is configured. |
| API documentation tooling | Stable endpoint inventory and team preference after conventions are proven. | Use the tool-neutral endpoint template in Section F; keep schemas and examples consistent. |

## Out of scope

This roadmap does not implement employee account/role management, product or stock logic, supplier workflows, checkout/payment behavior, database schemas/migrations, frontend pages, card processing, distributed service communication, sharding, or multi-master replication. Module-specific business logic and database access remain owned by their respective modules.
