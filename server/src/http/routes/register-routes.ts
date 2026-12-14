import { Router, type Express } from "express";
import type { ModuleName } from "../../shared/types/identifiers.js";
import { createHealthRouter } from "./health.routes.js";

export type ModuleRouters = Partial<Record<ModuleName, Router>>;

export function registerRoutes(app: Express, modules: ModuleRouters): void {
  app.use("/api", createHealthRouter());
  for (const moduleName of ["employees", "inventory", "sales"] as const) {
    app.use(`/api/${moduleName}`, modules[moduleName] ?? Router());
  }
}
