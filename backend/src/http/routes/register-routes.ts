import { Router, type Express } from "express";
import type { ModuleName } from "../../shared/types/identifiers.js";
import type { Logger } from "../../shared/logging/logger.js";
import { createHealthRouter, type HealthChecks } from "./health.routes.js";

export type ModuleRouters = Partial<Record<ModuleName, Router>>;

export function registerRoutes(app: Express, modules: ModuleRouters, healthChecks: HealthChecks, logger: Logger): void {
  app.use("/api", createHealthRouter(healthChecks, logger));
  for (const moduleName of ["employees", "inventory", "sales"] as const) {
    app.use(`/api/${moduleName}`, modules[moduleName] ?? Router());
  }
}
