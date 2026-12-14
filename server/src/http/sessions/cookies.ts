import type { Request, Response } from "express";
import type { AppConfig } from "../../config/types.js";

function cookieBase(config: AppConfig): string {
  const sameSite = config.session.sameSite[0]!.toUpperCase() + config.session.sameSite.slice(1);
  return `${config.session.cookieName}=; Path=/; HttpOnly; SameSite=${sameSite}${config.session.secureCookie ? "; Secure" : ""}`;
}

export function setSessionCookie(response: Response, config: AppConfig, token: string, expiresAt: Date): void {
  const maxAge = Math.max(0, expiresAt.getTime() - Date.now());
  const sameSite = config.session.sameSite[0]!.toUpperCase() + config.session.sameSite.slice(1);
  response.append("Set-Cookie", `${config.session.cookieName}=${token}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${Math.floor(maxAge / 1000)}; Expires=${expiresAt.toUTCString()}${config.session.secureCookie ? "; Secure" : ""}`);
}

export function clearSessionCookie(response: Response, config: AppConfig): void {
  response.append("Set-Cookie", `${cookieBase(config)}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`);
}

export function getCookieToken(request: Request, cookieName: string): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== cookieName) continue;
    const value = part.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{40,64}$/.test(value) ? value : null;
  }
  return null;
}
