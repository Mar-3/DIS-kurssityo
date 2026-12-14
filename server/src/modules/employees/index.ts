import { Router } from "express";
import type { ModuleContext } from "../module-context.js";

/** Employee-owned routes are composed here as the module is implemented. */
export function createEmployeesRouter(_context: ModuleContext): Router {
  return Router();
}
