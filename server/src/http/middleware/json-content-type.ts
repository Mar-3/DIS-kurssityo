import type { RequestHandler } from "express";
import { AppError } from "../../shared/errors/app-error.js";

export const requireJsonForBody: RequestHandler = (request, _response, next) => {
  if (["POST", "PUT", "PATCH"].includes(request.method)) {
    const hasBody = Boolean(request.headers["content-length"] && request.headers["content-length"] !== "0")
      || Boolean(request.headers["transfer-encoding"]);
    const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
    if (hasBody && contentType !== "application/json") {
      next(new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "This endpoint accepts application/json requests."));
      return;
    }
  }
  next();
};
