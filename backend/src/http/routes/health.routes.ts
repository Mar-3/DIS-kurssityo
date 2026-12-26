import { Router } from "express";
import type { Logger } from "../../shared/logging/logger.js";

/** Named checks that reject when a dependency is not ready to serve requests. */
export type HealthChecks = Readonly<Record<string, () => Promise<void>>>;

export function createHealthRouter(checks: HealthChecks, logger: Logger): Router {
  const router = Router();
  router.get("/health", async (_request, response) => {
    const results = await Promise.all(Object.entries(checks).map(async ([name, check]) => {
      try {
        await check();
        return [name, "ok"] as const;
      } catch (error) {
        logger.warn({ check: name, reason: error instanceof Error ? error.message : "Unknown error" }, "Health check failed");
        return [name, "failing"] as const;
      }
    }));
    const healthy = results.every(([, result]) => result === "ok");
    response.status(healthy ? 200 : 503).json({
      data: { status: healthy ? "ok" : "unavailable", ...(results.length ? { checks: Object.fromEntries(results) } : {}) },
    });
  });
  return router;
}
