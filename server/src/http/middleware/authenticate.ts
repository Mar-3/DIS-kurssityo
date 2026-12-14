import type { RequestHandler } from "express";
import type { AppConfig } from "../../config/types.js";
import type { Logger } from "../../shared/logging/logger.js";
import { AuthenticationError } from "../../shared/errors/app-error.js";
import { SessionService } from "../../shared/auth/session-service.js";
import { clearSessionCookie, getCookieToken } from "../sessions/cookies.js";

export function authenticate(config: AppConfig, sessions: SessionService, logger: Logger): RequestHandler {
  return async (request, response, next) => {
    const cookieToken = getCookieToken(request, config.session.cookieName);
    if (!cookieToken) {
      logger.security({ requestId: request.requestId, reason: "missing_session" }, "Authentication rejected");
      next(new AuthenticationError());
      return;
    }
    try {
      const result = await sessions.resolve(cookieToken);
      if (!result) {
        clearSessionCookie(response, config);
        logger.security({ requestId: request.requestId, reason: "invalid_session" }, "Authentication rejected");
        next(new AuthenticationError());
        return;
      }
      request.auth = {
        ...result.user,
        sessionIssuedAt: result.session.createdAt,
        sessionExpiresAt: result.session.expiresAt,
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}
