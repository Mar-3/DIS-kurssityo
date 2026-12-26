import express, { type Express, type Router } from "express";
import type { AppConfig } from "./config/types.js";
import { errorHandler } from "./http/middleware/error-handler.js";
import { notFound } from "./http/middleware/not-found.js";
import { requestContext } from "./http/middleware/request-context.js";
import { requestLogger } from "./http/middleware/request-logger.js";
import { requireJsonForBody } from "./http/middleware/json-content-type.js";
import { securityHeaders } from "./http/middleware/security-headers.js";
import type { HealthChecks } from "./http/routes/health.routes.js";
import { registerRoutes } from "./http/routes/register-routes.js";
import type { Logger } from "./shared/logging/logger.js";
import type { ModuleName } from "./shared/types/identifiers.js";

export interface AppDependencies {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly modules?: Partial<Record<ModuleName, Router>>;
  /** Dependencies reported by GET /api/health. */
  readonly healthChecks?: HealthChecks;
}

/** Creates the HTTP application without listening or opening external connections. */
export function createApp(dependencies: AppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", dependencies.config.trustProxy);

  app.use(securityHeaders(dependencies.config));
  app.use(requestContext);
  app.use(requestLogger(dependencies.logger));
  app.use(requireJsonForBody);
  app.use(express.json({ limit: dependencies.config.jsonBodyLimit, strict: true }));

  registerRoutes(app, dependencies.modules ?? {}, dependencies.healthChecks ?? {}, dependencies.logger);
  app.use(notFound);
  app.use(errorHandler(dependencies.logger));
  return app;
}
