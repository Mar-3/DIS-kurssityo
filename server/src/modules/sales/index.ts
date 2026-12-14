import { Router } from "express";
import type { ModuleContext } from "../module-context.js";

/** Sales-owned routes are composed here as the module is implemented. */
export function createSalesRouter(_context: ModuleContext): Router {
  return Router();
}
