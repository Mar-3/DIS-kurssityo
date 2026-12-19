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
import { createInventoryModule, PostgresCatalogOutbox, PostgresInventoryRepository } from "./modules/inventory/index.js";
import type { InventoryRepository } from "./modules/inventory/index.js";
import { PostgresDatabase } from "./shared/database/postgres.js";
import { createSalesRouter } from "./modules/sales/index.js";
import { InMemoryInventoryRepository } from "./modules/inventory/infrastructure/memory/inventory.repository.js";
import { calculatePricing } from "./modules/inventory/domain/pricing.js";
import { sampleProducts } from "./modules/sales/infrastructure/memory/fixtures.js";
import { MemoryProductCatalogRepository, MemoryReceiptRepository } from "./modules/sales/infrastructure/memory/memory-repositories.js";
import type { Receipt as SalesReceipt } from "./modules/sales/domain/models.js";
import type { WarehouseReceiptSummary } from "./modules/inventory/domain/models.js";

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
// Inventory uses its PostgreSQL database when INVENTORY_DATABASE_URL (or INVENTORY_DB_*) is set,
// otherwise the volatile in-memory repository.
const inventoryDatabase = config.databases.inventory ? new PostgresDatabase(config.databases.inventory, "bean-counter-inventory") : undefined;
const inventoryRepository: InventoryRepository = inventoryDatabase ? new PostgresInventoryRepository(inventoryDatabase) : new InMemoryInventoryRepository();
// TODO: Replace this in-process catalog mirror with Sales' PostgreSQL logical-replication subscription.
const salesCatalog = new MemoryProductCatalogRepository(inventoryDatabase ? [] : sampleProducts);
// Sales-owned receipts, read by Inventory's warehouse billing view (customer purchases)
// through its SalesReceiptReader port, never through the Sales database.
const salesReceipts = new MemoryReceiptRepository();
const toCustomerPurchase = async (receipt: SalesReceipt): Promise<WarehouseReceiptSummary> => ({
  id: receipt.orderId,
  type: "customer_purchase",
  occurredAt: receipt.issuedAt,
  reference: receipt.receiptNumber,
  counterparty: { id: receipt.customerId },
  lines: await Promise.all(receipt.items.map(async (item) => ({
    productId: (await salesCatalog.findByEan(item.productEan))?.productId ?? "",
    productName: item.productName,
    ean: item.productEan,
    quantity: item.quantity,
    unitPriceMinor: item.unitPriceMinor,
  }))),
  totalMinor: receipt.totalMinor,
  currency: receipt.currency,
});
const inventoryModule = createInventoryModule(moduleContext, {
  repository: inventoryRepository,
  salesReceiptReader: {
    async listCustomerPurchaseReceipts() {
      return Promise.all((await salesReceipts.list()).map(toCustomerPurchase));
    },
    async getCustomerPurchaseReceipt(orderId: string) {
      const receipt = await salesReceipts.findByOrderId(orderId);
      return receipt ? toCustomerPurchase(receipt) : null;
    },
  },
  ...(inventoryDatabase ? { catalogOutbox: new PostgresCatalogOutbox(inventoryDatabase) } : {}),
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
const sampleInventoryProducts = sampleProducts.map((product) => ({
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
}));
if (!inventoryDatabase) {
  await Promise.all(sampleInventoryProducts.map((product) => inventoryRepository.createProduct(product)));
} else {
  try {
    await inventoryDatabase.checkHealth();
    // Development convenience: an empty Inventory database gets the demo products once.
    if (config.environment === "development" && (await inventoryRepository.listProducts({})).length === 0) {
      for (const product of sampleInventoryProducts) await inventoryRepository.createProduct(product);
      logger.info({ count: sampleInventoryProducts.length }, "Seeded empty Inventory database with demo products");
    }
    // Fill the in-process Sales catalog from Inventory so checkout uses Inventory's product IDs and prices.
    for (const product of await inventoryRepository.listProducts({})) {
      await salesCatalog.replace({
        productId: product.id,
        ean: product.ean,
        name: product.name,
        active: product.active,
        unitPriceMinor: product.pricing.salePriceMinor,
        currency: product.pricing.currency,
        catalogUpdatedAt: product.updatedAt,
      });
    }
    logger.info({ module: "inventory" }, "Inventory is using PostgreSQL");
  } catch (error) {
    logger.error({ errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Inventory database is unreachable; check INVENTORY_DATABASE_URL and that the database is running");
    process.exit(1);
  }
}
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
      receiptRepository: salesReceipts,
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
      void inventoryDatabase?.close();
    });
  });
}
