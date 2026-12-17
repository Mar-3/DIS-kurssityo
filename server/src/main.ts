import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createConsoleLogger } from "./shared/logging/logger.js";
import { InMemorySessionStore } from "./shared/auth/session-store.js";
import { SessionService } from "./shared/auth/session-service.js";
import { authenticate } from "./http/middleware/authenticate.js";
import { requirePermissions, requireRoles } from "./http/middleware/authorize.js";
import type { ModuleContext } from "./modules/module-context.js";
import { createEmployeesRouter, resolveEmployeeAuthorization } from "./modules/employees/index.js";
import { InMemoryEmployeeRepository } from "./modules/employees/infrastructure/memory/employee.repository.js";
import { ScryptPasswordHasher } from "./modules/employees/application/password-hasher.js";
import { createInventoryModule } from "./modules/inventory/index.js";
import { createSalesRouter } from "./modules/sales/index.js";
import { InMemoryInventoryRepository } from "./modules/inventory/infrastructure/memory/inventory.repository.js";
import { calculatePricing } from "./modules/inventory/domain/pricing.js";
import { sampleProducts } from "./modules/sales/infrastructure/memory/fixtures.js";
import { MemoryProductCatalogRepository } from "./modules/sales/infrastructure/memory/memory-repositories.js";

const config = loadConfig();
if (config.environment === "production") {
  throw new Error("Production startup is disabled until a persistent PostgreSQL session store is configured.");
}

const logger = createConsoleLogger(config.environment);
const sessionStore = new InMemorySessionStore();
// TODO(E-21/E-22): Wire Employees-owned PostgreSQL account/audit adapters and revoke sessions when an account is disabled.
// TODO: Replace the other volatile session and module repositories/outboxes with their module-owned PostgreSQL adapters before production use.
// TODO: Add PostgreSQL integration tests for module-owned migrations, repository constraints and identity sequences, correct seed placement, data preservation, and restart/retry recovery across module boundaries.
const employeeRepository = new InMemoryEmployeeRepository();
const employeeDependencies = { employees: employeeRepository, audit: employeeRepository, passwords: new ScryptPasswordHasher() };
const authResolver = {
  async resolveUser(userId: string) {
    if (config.environment === "development" && process.env.EMPLOYEES_DEMO_MODE === "true") {
      return resolveEmployeeAuthorization(userId, employeeRepository);
    }
    return null;
  },
};
const sessions = new SessionService(sessionStore, authResolver, config);
const moduleContext: ModuleContext = {
  config,
  logger,
  sessions,
  authenticate: authenticate(config, sessions, logger),
  requireRoles: (roles) => requireRoles(roles, logger),
  requirePermissions: (permissions) => requirePermissions(permissions, logger),
};
const inventoryRepository = new InMemoryInventoryRepository();
// TODO: Replace this in-process catalog mirror with Sales' PostgreSQL logical-replication subscription.
const salesCatalog = new MemoryProductCatalogRepository(sampleProducts);
const inventoryModule = createInventoryModule(moduleContext, {
  repository: inventoryRepository,
  catalogPublisher: {
    async publish(event) {
      await salesCatalog.replace({
        productId: event.product.id,
        ean: event.product.ean,
        name: event.product.name,
        active: event.product.active,
        unitPriceMinor: event.product.salePriceMinor,
        currency: event.product.currency,
        catalogUpdatedAt: event.changedAt,
      });
    },
  },
});
const seededAt = new Date().toISOString();
await Promise.all(sampleProducts.map((product) => inventoryRepository.createProduct({
  id: product.productId,
  name: product.name,
  ean: product.ean,
  active: product.active,
  pricing: calculatePricing(Math.floor(product.unitPriceMinor * 0.6), product.unitPriceMinor, product.currency, seededAt),
  stockQuantity: product.active ? 100 : 0,
  reorderLevel: null,
  locationIds: [],
  createdAt: seededAt,
  updatedAt: seededAt,
  version: 1,
})));
const clientDist = resolve(fileURLToPath(new URL("../../dist", import.meta.url)));
const app = createApp({
  config,
  logger,
  clientDist,
  modules: {
    employees: createEmployeesRouter(moduleContext, employeeDependencies),
    inventory: inventoryModule.router,
    sales: createSalesRouter(moduleContext, {
      productCatalog: salesCatalog,
      inventorySalesPort: { publish: (event) => inventoryModule.saleCompletedConsumer.consume(event).then(() => undefined) },
    }),
  },
});

const server = createServer(app);
const catalogRetry = setInterval(() => {
  void inventoryModule.catalogOutboxDispatcher.dispatchBatch().catch((error: unknown) => {
    logger.error({ errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Catalog outbox dispatch failed");
  });
}, 1_000);
catalogRetry.unref();
server.listen(config.port, config.host, () => {
  logger.info({ port: config.port, host: config.host }, `Bean Counter API listening on ${config.host}:${config.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close((error) => {
      if (error) {
        logger.error({ errorName: error.name }, "Server shutdown failed");
        process.exitCode = 1;
      }
    });
  });
}
