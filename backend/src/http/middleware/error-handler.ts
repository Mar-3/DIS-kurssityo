import type { ErrorRequestHandler } from "express";
import { AppError } from "../../shared/errors/app-error.js";
import type { Logger } from "../../shared/logging/logger.js";
import type { ApiErrorResponse } from "../responses/api-error.js";

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    let appError: AppError;
    if (error instanceof AppError) {
      appError = error;
    } else if (isBodyParserError(error, "entity.parse.failed")) {
      appError = new AppError(400, "MALFORMED_JSON", "The request body contains malformed JSON.");
    } else if (isBodyParserError(error, "entity.too.large")) {
      appError = new AppError(413, "PAYLOAD_TOO_LARGE", "The request body exceeds the allowed size.");
    } else if (error instanceof URIError) {
      appError = new AppError(400, "MALFORMED_URL", "The request URL contains malformed encoding.");
    } else {
      appError = new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred.");
    }

    const fields = {
      requestId: request.requestId,
      method: request.method,
      path: request.route?.path ? `${request.baseUrl}${request.route.path}` : "[unmatched]",
      statusCode: appError.statusCode,
      code: appError.code,
      exceptionType: error instanceof Error ? error.name : "UnknownError",
    };
    if (appError.statusCode >= 500) logger.error(fields, "Request failed");
    else logger.warn({ ...fields, error: undefined }, "Request rejected");

    const body: ApiErrorResponse = {
      error: {
        code: appError.code,
        message: appError.message,
        requestId: request.requestId ?? "unknown",
        ...(appError.details ? { details: appError.details } : {}),
      },
    };
    response.status(appError.statusCode).json(body);
  };
}

function isBodyParserError(error: unknown, type: string): boolean {
  return Boolean(error && typeof error === "object" && "type" in error && error.type === type);
}
