import { randomUUID } from "node:crypto";
import { AuthorizationError, ConflictError } from "../../../shared/errors/app-error.js";
import type { AuditEvent } from "../../../shared/contracts/audit-event.js";
import type { UserAuthorization } from "../../../shared/types/identifiers.js";
import type { AccountChange, EmployeeAuthorizationRecord } from "./ports.js";

/**
 * Decides whether `actor` may make `change`. Throws when not, otherwise returns the audit events to store
 * with it; none means the account already is as requested. `otherActiveAdministrators` excludes `target`.
 */
export function reviewAccountChange(
  actor: UserAuthorization,
  requestId: string,
  change: AccountChange,
  target: EmployeeAuthorizationRecord,
  otherActiveAdministrators: number,
): readonly AuditEvent[] {
  const role = change.role !== undefined && change.role !== target.role ? change.role : undefined;
  const active = change.active !== undefined && change.active !== target.accountActive ? change.active : undefined;
  if (change.active && !target.employeeActive) throw new ConflictError("This person is no longer an active employee.");
  if (role === undefined && active === undefined) return [];

  if (actor.userId === target.userId) throw new ConflictError("You cannot change your own role or disable your own account.");
  const targetIsAdministrator = target.role === "database_administrator";
  if ((targetIsAdministrator || role === "database_administrator") && !actor.roles.includes("database_administrator")) {
    throw new AuthorizationError("Only a database administrator can change an administrator account or grant that role.");
  }
  const removesAdministrator = targetIsAdministrator && target.accountActive && target.employeeActive && (role !== undefined || active === false);
  if (removesAdministrator && otherActiveAdministrators === 0) {
    throw new ConflictError("The last active administrator must keep access.");
  }

  const event = (action: string, summary: AuditEvent["summary"]): AuditEvent => ({
    eventId: randomUUID(),
    actorEmployeeId: actor.employeeId ?? actor.userId,
    action,
    resourceType: "employee",
    resourceId: String(target.employeeId),
    occurredAt: new Date().toISOString(),
    requestId,
    summary: { account: target.username, ...summary },
  });
  return [
    ...(role === undefined ? [] : [event("CHANGE_EMPLOYEE_ROLE", { from: target.role, to: role })]),
    ...(active === undefined ? [] : [event(active ? "ENABLE_ACCOUNT" : "DISABLE_ACCOUNT", {})]),
  ];
}
