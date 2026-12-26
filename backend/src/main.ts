import { createServer } from "node:http";
import { createApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createConsoleLogger } from "./shared/logging/logger.js";
import { InMemorySessionStore } from "./shared/auth/session-store.js";
import { PostgresSessionStore } from "./shared/auth/postgres-session-store.js";
import { SessionService } from "./shared/auth/session-service.js";
import { authenticate } from "./http/middleware/authenticate.js";
import { requirePermissions, requireRoles } from "./http/middleware/authorize.js";
import type { ModuleContext } from "./modules/module-context.js";
import { createEmployeesRouter, resolveEmployeeAuthorization } from "./modules/employees/index.js";
import { InMemoryEmployeeRepository } from "./modules/employees/infrastructure/memory/employee.repository.js";
import { PostgresEmployeeRepository } from "./modules/employees/infrastructure/postgres/employee.repository.js";
import { ScryptPasswordHasher, hashDemoPassword } from "./modules/employees/application/password-hasher.js";
import { createInventoryModule, PostgresCatalogOutbox, PostgresInventoryRepository } from "./modules/inventory/index.js";
import type { InventoryRepository } from "./modules/inventory/index.js";
import { PostgresDatabase } from "./shared/database/postgres.js";
import { withTimeLimit } from "./shared/time-limit.js";
import {
  createSalesModule,
  createSalesRouter,
  checkCatalogReplication,
  PostgresCartRepository,
  PostgresOrderRepository,
  PostgresPaymentRepository,
  PostgresProductCatalogRepository,
  PostgresReceiptRepository,
  PostgresOutboxRepository,
  PostgresSaleTransaction,
  SalesOutboxDispatcher,
} from "./modules/sales/index.js";
import { InMemoryInventoryRepository } from "./modules/inventory/infrastructure/memory/inventory.repository.js";
import type { Product as InventoryProduct } from "./modules/inventory/domain/models.js";
import { createDemoProducts, ensureDemoProducts } from "./modules/inventory/demo-products.js";
import { ensureDemoProductSuppliers } from "./modules/inventory/demo-supplier.js";
import { ensureDemoProductLocations } from "./modules/inventory/demo-locations.js";
import { ensureDemoTransactions } from "./modules/inventory/demo-transactions.js";
import { sampleProducts } from "./modules/sales/infrastructure/memory/fixtures.js";
import { MemoryOutboxRepository, MemoryProductCatalogRepository, MemoryReceiptRepository } from "./modules/sales/infrastructure/memory/memory-repositories.js";
import type { Product as SalesProduct, Receipt as SalesReceipt } from "./modules/sales/domain/models.js";
import type { InventorySalesPort, StockReservationPort } from "./modules/sales/application/ports.js";
import type { AuditRecorder } from "./shared/contracts/audit-event.js";
import type { WarehouseReceiptSummary } from "./modules/inventory/domain/models.js";

const config = loadConfig();
if (config.environment === "production") {
  throw new Error("Production startup is not enabled for this project yet.");
}

const logger = createConsoleLogger(config.environment);
// TODO(E-21/E-22): Revoke active sessions when an account is disabled.
// TODO: Add PostgreSQL integration tests for module-owned migrations, repository constraints and identity sequences, correct seed placement, data preservation, and restart/retry recovery across module boundaries.
const employeesDatabase = config.databases.employees
  ? new PostgresDatabase(config.databases.employees, "bean-counter-employees")
  : undefined;
const employeeRepository = employeesDatabase
  ? new PostgresEmployeeRepository(employeesDatabase)
  : new InMemoryEmployeeRepository();
if (employeesDatabase) {
  await employeesDatabase.checkHealth();
  await requireTable(employeesDatabase, "app.session", "postgres/migrations/employees/V20261226_20__sessions.sql");
  if (config.environment === "development" && process.env.EMPLOYEES_DEMO_MODE === "true") {
    await (employeeRepository as PostgresEmployeeRepository).ensureDemoAccounts(hashDemoPassword);
  }
}
const employeeDependencies = { employees: employeeRepository, audit: employeeRepository, passwords: new ScryptPasswordHasher() };
const authResolver = {
  async resolveUser(userId: string) {
    if (config.environment === "development" && process.env.EMPLOYEES_DEMO_MODE === "true") {
      return resolveEmployeeAuthorization(userId, employeeRepository);
    }
    return null;
  },
};
const sessionStore = employeesDatabase ? new PostgresSessionStore(employeesDatabase) : new InMemorySessionStore();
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
const salesDatabase = config.databases.sales ? new PostgresDatabase(config.databases.sales, "bean-counter-sales") : undefined;
if (salesDatabase) {
  await salesDatabase.checkHealth();
  await requireTable(salesDatabase, "app.cart", "postgres/migrations/sales/V20261226_20__carts.sql");
}
const salesCatalog = salesDatabase
  ? new PostgresProductCatalogRepository(salesDatabase)
  : new MemoryProductCatalogRepository(inventoryDatabase ? [] : sampleProducts);
// Inventory's warehouse billing view reads customer purchase summaries through this port.
const salesReceipts = salesDatabase ? new PostgresReceiptRepository(salesDatabase) : new MemoryReceiptRepository();
const toCustomerPurchase = (receipt: SalesReceipt): WarehouseReceiptSummary => ({
  id: receipt.orderId,
  type: "customer_purchase",
  occurredAt: receipt.issuedAt,
  reference: receipt.receiptNumber,
  counterparty: { id: receipt.customerId },
  // The product ID comes from the sale itself: an EAN can later be reused for another product.
  lines: receipt.items.map((item) => ({
    productId: item.productId,
    productName: item.productName,
    ean: item.productEan,
    quantity: item.quantity,
    unitPriceMinor: item.unitPriceMinor,
  })),
  totalMinor: receipt.totalMinor,
  currency: receipt.currency,
});
// Inventory and Sales write to the audit log that Employees owns. If that fails, the whole event goes to the server log.
const auditRecorder: AuditRecorder = {
  async record(event) {
    try {
      await employeeRepository.record(event);
    } catch (error) {
      logger.error({ event, reason: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Audit event could not be stored");
    }
  },
};
const inventoryModule = createInventoryModule(moduleContext, {
  auditRecorder,
  repository: inventoryRepository,
  salesReceiptReader: {
    async listCustomerPurchaseReceipts() {
      return (await salesReceipts.list()).map(toCustomerPurchase);
    },
    async getCustomerPurchaseReceipt(orderId: string) {
      const receipt = await salesReceipts.findByOrderId(orderId);
      return receipt ? toCustomerPurchase(receipt) : null;
    },
  },
  ...(inventoryDatabase ? { catalogOutbox: new PostgresCatalogOutbox(inventoryDatabase) } : {}),
  catalogPublisher: salesDatabase ? { async publish() {} } : {
    async publish(event) {
      await (salesCatalog as MemoryProductCatalogRepository).replace({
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
const salesOutbox = salesDatabase ? new PostgresOutboxRepository(salesDatabase) : new MemoryOutboxRepository();
// Sales never waits longer than this for Inventory, whose writes can stall while its standby is down.
const INVENTORY_WAIT_MS = 3_000;
const askInventory = <T>(work: Promise<T>) => withTimeLimit(work, INVENTORY_WAIT_MS, "Inventory did not answer in time.");
const inventorySalesPort: InventorySalesPort = {
  publish: (event) => askInventory(inventoryModule.saleCompletedConsumer.consume(event)).then(() => undefined),
};
// How long an unpaid order keeps its stock. Starting a payment renews the hold.
const STOCK_HOLD_MS = 30 * 60_000;
const logReservationFailure = (error: unknown): never => {
  logger.warn({ reason: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Stock reservation failed; the sale continues without it");
  throw error;
};
const stockReservations: StockReservationPort = {
  reserve(orderId, items) {
    const now = Date.now();
    return askInventory(inventoryRepository.reserveStock({
      saleId: orderId, items, now: new Date(now).toISOString(), expiresAt: new Date(now + STOCK_HOLD_MS).toISOString(),
    })).catch(logReservationFailure);
  },
  release: (orderId) => askInventory(inventoryRepository.releaseStock(orderId)).catch(logReservationFailure),
};
const toSalesProduct = (product: InventoryProduct): SalesProduct => ({
  productId: product.id,
  ean: product.ean,
  name: product.name,
  active: product.active,
  unitPriceMinor: product.pricing.salePriceMinor,
  currency: product.pricing.currency,
  catalogUpdatedAt: product.updatedAt,
});
// Checkout confirms prices with Inventory, because the replicated catalog in Sales can fall behind.
const catalogSource = {
  async findByEan(ean: string) {
    try {
      const product = await askInventory(inventoryRepository.findProductByEan(ean));
      return product ? toSalesProduct(product) : null;
    } catch (error) {
      logger.warn({ ean, reason: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Inventory could not confirm a price at checkout");
      throw error;
    }
  },
};
const sampleInventoryProducts = createDemoProducts(new Date().toISOString());
if (!inventoryDatabase) {
  await Promise.all(sampleInventoryProducts.map((product) => inventoryRepository.createProduct(product)));
  await ensureDemoProductSuppliers(inventoryRepository, sampleInventoryProducts);
  await ensureDemoProductLocations(inventoryRepository, sampleInventoryProducts);
} else {
  try {
    await inventoryDatabase.checkHealth();
    if (config.environment === "development") {
      const added = await ensureDemoProducts(inventoryRepository, sampleInventoryProducts);
      if (added > 0) logger.info({ count: added }, "Added demo products to the Inventory database");
      await ensureDemoProductSuppliers(inventoryRepository, sampleInventoryProducts);
      await ensureDemoProductLocations(inventoryRepository, sampleInventoryProducts);
    }
    // Keep the memory fallback catalog aligned when Sales PostgreSQL is not configured.
    if (!salesDatabase) for (const product of await inventoryRepository.listProducts({})) {
      await (salesCatalog as MemoryProductCatalogRepository).replace(toSalesProduct(product));
    }
    logger.info({ module: "inventory" }, "Inventory is using PostgreSQL");
  } catch (error) {
    logger.error({ errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Inventory database is unreachable; check INVENTORY_DATABASE_URL and that the database is running");
    process.exit(1);
  }
  // Without this table every stock deduction would fail after the customer has paid.
  await requireTable(inventoryDatabase, "app.stockreservation", "postgres/migrations/inventory/V20261226_01__stock_reservations.sql");
}
if (config.environment === "development") {
  const inventoryProducts = await inventoryRepository.listProducts({});
  const seedCatalog = new MemoryProductCatalogRepository(inventoryProducts.map(toSalesProduct));
  const seedSales = createSalesModule({
    productCatalog: seedCatalog,
    ...(salesDatabase ? {
      orderRepository: new PostgresOrderRepository(salesDatabase),
      paymentRepository: new PostgresPaymentRepository(salesDatabase),
      receiptRepository: new PostgresReceiptRepository(salesDatabase),
      saleTransaction: new PostgresSaleTransaction(salesDatabase),
    } : {}),
    outboxRepository: salesOutbox,
    inventorySalesPort,
  });
  // Example data is optional: a problem with it must not keep the API from starting.
  await ensureDemoTransactions(inventoryRepository, seedSales, inventoryProducts).catch((error: unknown) => {
    logger.error({ reason: error instanceof Error ? error.message : "Unknown error" }, "Demo transactions could not be completed; continuing without them");
  });
}
const salesModule = createSalesModule({
  productCatalog: salesCatalog,
  receiptRepository: salesReceipts,
  ...(salesDatabase ? {
    cartRepository: new PostgresCartRepository(salesDatabase),
    orderRepository: new PostgresOrderRepository(salesDatabase),
    paymentRepository: new PostgresPaymentRepository(salesDatabase),
    saleTransaction: new PostgresSaleTransaction(salesDatabase),
  } : {}),
  outboxRepository: salesOutbox,
  inventorySalesPort,
  stockReservations,
  ...(salesDatabase && inventoryDatabase ? { catalogSource } : {}),
});
const app = createApp({
  config,
  logger,
  modules: {
    employees: createEmployeesRouter(moduleContext, employeeDependencies),
    inventory: inventoryModule.router,
    sales: createSalesRouter(moduleContext, { auditRecorder }, salesModule),
  },
  healthChecks: {
    ...(employeesDatabase ? { employeesDatabase: () => employeesDatabase.checkHealth() } : {}),
    ...(inventoryDatabase ? { inventoryDatabase: () => inventoryDatabase.checkHealth() } : {}),
    ...(salesDatabase ? { salesDatabase: () => salesDatabase.checkHealth() } : {}),
    ...(salesDatabase && inventoryDatabase ? { catalogReplication: () => checkCatalogReplication(salesDatabase) } : {}),
  },
});

const server = createServer(app);
const catalogRetry = setInterval(() => {
  void inventoryModule.catalogOutboxDispatcher.dispatchBatch().catch((error: unknown) => {
    logger.error({ errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Catalog outbox dispatch failed");
  });
}, 1_000);
catalogRetry.unref();
const salesOutboxDispatcher = new SalesOutboxDispatcher(salesOutbox, inventorySalesPort);
let dispatchingSales = false;
const salesRetry = setInterval(() => {
  if (dispatchingSales) return;
  dispatchingSales = true;
  void salesOutboxDispatcher.dispatchBatch().then(({ failed }) => {
    for (const failure of failed) logger.warn({ eventId: failure.eventId, attempts: failure.attempts, reason: failure.errorName }, "Sale not yet applied to Inventory stock; it will be retried");
  }).catch((error: unknown) => {
    logger.error({ errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Sales outbox dispatch failed");
  }).finally(() => { dispatchingSales = false; });
}, 1_000);
salesRetry.unref();
const unpaidOrderExpiry = setInterval(() => {
  void salesModule.cancellation.expireUnpaid().then((expired) => {
    if (expired) logger.info({ count: expired }, "Cancelled expired unpaid orders");
  }).catch((error: unknown) => {
    logger.error({ errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR" }, "Expiring unpaid orders failed");
  });
}, 60_000);
unpaidOrderExpiry.unref();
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
      void employeesDatabase?.close();
      void salesDatabase?.close();
    });
  });
}

/** Stops the API at startup, with the migration to apply, instead of failing on later requests. */
async function requireTable(database: PostgresDatabase, table: string, migration: string): Promise<void> {
  const result = await database.query("SELECT to_regclass($1) IS NOT NULL AS present", [table]);
  if (result.rows[0]?.present) return;
  logger.error({ migration }, "A database is missing a migration; apply it and start again");
  process.exit(1);
}
