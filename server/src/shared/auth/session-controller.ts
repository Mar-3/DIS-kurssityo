import type { Response } from "express";
import type { AppConfig } from "../../config/types.js";
import { clearSessionCookie, getCookieToken, setSessionCookie } from "../../http/sessions/cookies.js";
import type { Logger } from "../logging/logger.js";
import { SessionService } from "./session-service.js";

/** Called only after the Employee module has verified credentials. */
export async function establishVerifiedSession(
  userId: string,
  oldCookieToken: string | undefined,
  response: Response,
  config: AppConfig,
  sessions: SessionService,
): Promise<void> {
  const credentials = await sessions.createForVerifiedUser(userId, oldCookieToken);
  setSessionCookie(response, config, credentials.cookieToken, credentials.expiresAt);
}

/** Logout invalidates the server-side record before clearing the browser cookie. */
export async function destroyCurrentSession(
  request: Parameters<typeof getCookieToken>[0],
  response: Response,
  config: AppConfig,
  sessions: SessionService,
  logger?: Logger,
): Promise<void> {
  const token = getCookieToken(request, config.session.cookieName);
  if (token) {
    try {
      await sessions.destroy(token);
      logger?.security({ requestId: request.requestId, actorId: request.auth?.userId, event: "logout" }, "Session ended");
    } finally {
      clearSessionCookie(response, config);
    }
    return;
  }
  clearSessionCookie(response, config);
}
