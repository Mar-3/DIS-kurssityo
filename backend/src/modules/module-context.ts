import type { RequestHandler } from "express";
import type { AppConfig } from "../config/types.js";
import type { SessionService } from "../shared/auth/session-service.js";
import type { Logger } from "../shared/logging/logger.js";
import type { EmployeeRole, Permission } from "../shared/types/identifiers.js";

export interface ModuleContext {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly sessions: SessionService;
  readonly authenticate: RequestHandler;
  readonly requireRoles: (roles: readonly EmployeeRole[]) => RequestHandler;
  readonly requirePermissions: (permissions: readonly Permission[]) => RequestHandler;
}
