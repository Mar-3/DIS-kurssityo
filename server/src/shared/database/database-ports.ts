import type { ModuleName } from "../types/identifiers.js";

/** Module-owned database adapters expose health/close without sharing schemas or queries. */
export interface ModuleDatabaseAdapter {
  checkHealth(): Promise<void>;
  close(): Promise<void>;
}

export type ModuleDatabaseAdapters = Partial<Record<ModuleName, ModuleDatabaseAdapter>>;
