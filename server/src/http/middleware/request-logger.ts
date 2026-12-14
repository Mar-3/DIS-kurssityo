import { performance } from "node:perf_hooks";
import type { RequestHandler } from "express";
import type { Logger } from "../../shared/logging/logger.js";

export function requestLogger(logger: Logger): RequestHandler {
  return (request, response, next) => {
    const startedAt = performance.now();
    response.on("finish", () => {
      logger.info({
        requestId: request.requestId,
        method: request.method,
        path: request.route?.path ? `${request.baseUrl}${request.route.path}` : "[unmatched]",
        statusCode: response.statusCode,
        durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
        actorId: request.auth?.userId,
      }, "HTTP request completed");
    });
    next();
  };
}
