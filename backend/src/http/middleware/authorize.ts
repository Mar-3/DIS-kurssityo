import type { RequestHandler } from "express";
import type { EmployeeRole, Permission } from "../../shared/types/identifiers.js";
import { AuthenticationError, AuthorizationError } from "../../shared/errors/app-error.js";
import type { Logger } from "../../shared/logging/logger.js";

export function requireRoles(roles: readonly EmployeeRole[], logger?: Logger): RequestHandler {
  return (request, _response, next) => {
    const actor = request.auth;
    if (!actor) {
      next(new AuthenticationError());
      return;
    }
    if (!roles.some((role) => actor.roles.includes(role))) {
      logger?.security({ requestId: request.requestId, actorId: actor.userId, decision: "denied", policy: "role" }, "Authorization denied");
      next(new AuthorizationError());
      return;
    }
    next();
  };
}

export function requirePermissions(permissions: readonly Permission[], logger?: Logger): RequestHandler {
  return (request, _response, next) => {
    const actor = request.auth;
    if (!actor) {
      next(new AuthenticationError());
      return;
    }
    if (!permissions.every((permission) => actor.permissions.includes(permission))) {
      logger?.security({ requestId: request.requestId, actorId: actor.userId, decision: "denied", policy: "permission" }, "Authorization denied");
      next(new AuthorizationError());
      return;
    }
    next();
  };
}
