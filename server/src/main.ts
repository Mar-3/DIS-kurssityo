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
import { createEmployeesRouter } from "./modules/employees/index.js";
import { createInventoryModule } from "./modules/inventory/index.js";
import { createSalesRouter } from "./modules/sales/index.js";
import { resolveEmployeeAuthorization } from "./modules/employees/index.js";
import { inventoryPermissions } from "./modules/inventory/inventory-permissions.js";
import { salesPermissions } from "./modules/sales/permissions.js";

const config = loadConfig();
if (config.environment === "production") {
  throw new Error("Production startup is disabled until a persistent PostgreSQL session store is configured.");
}

const logger = createConsoleLogger(config.environment);
const sessionStore = new InMemorySessionStore();
const authResolver = {
  async resolveUser(userId: string) {
    if (config.environment === "development" && process.env.INVENTORY_DEMO_MODE === "true" && userId === "inventory-demo-warehouse-employee") {
      return {
        userId,
        roles: ["warehouse_employee"] as const,
        permissions: Object.values(inventoryPermissions),
      };
    }
    if (config.environment === "development" && process.env.SALES_DEMO_MODE === "true" && userId === "sales-demo-cashier") {
      return {
        userId,
        roles: ["cashier"] as const,
        permissions: Object.values(salesPermissions),
      };
    }
    if (config.environment === "development" && process.env.EMPLOYEES_DEMO_MODE === "true") {
      return resolveEmployeeAuthorization(userId);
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
const inventoryModule = createInventoryModule(moduleContext);
const clientDist = resolve(fileURLToPath(new URL("../../dist", import.meta.url)));
const app = createApp({
  config,
  logger,
  clientDist,
  modules: {
    employees: createEmployeesRouter(moduleContext),
    inventory: inventoryModule.router,
    sales: createSalesRouter(moduleContext),
  },
});

const server = createServer(app);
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
