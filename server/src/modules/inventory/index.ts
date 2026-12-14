import { Router } from "express";
import type { ModuleContext } from "../module-context.js";

/** Inventory-owned routes are composed here as the module is implemented. */
export function createInventoryRouter(_context: ModuleContext): Router {
  return Router();
}
