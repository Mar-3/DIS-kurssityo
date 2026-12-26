import { createHash } from "node:crypto";
import type { RequestHandler, Response } from "express";
import type { AuditEvent, AuditRecorder } from "../../../shared/contracts/audit-event.js";
import type { ModuleContext } from "../../module-context.js";

type SalesAuditEntry = Pick<AuditEvent, "action" | "resourceType" | "resourceId" | "summary" | "outcome">;

/** Marks what this request did. It is recorded once the response has been sent successfully. */
export function auditAs(response: Response, entry: SalesAuditEntry): void {
  response.locals.audit = entry;
}

export function recordSalesAudit(context: ModuleContext, recorder: AuditRecorder): RequestHandler {
  return (request, response, next) => {
    response.once("finish", () => {
      const entry = response.locals.audit as SalesAuditEntry | undefined;
      const actor = request.auth;
      if (!entry || !actor || response.statusCode >= 300) return;
      void recorder.record({
        ...entry,
        // A retried request repeats the same action on the same resource and must not be listed twice.
        eventId: stableUuid(`sales:${entry.action}:${entry.resourceId}`),
        actorEmployeeId: actor.employeeId ?? actor.userId,
        occurredAt: new Date().toISOString(),
        requestId: request.requestId,
      }).catch(() => {
        context.logger.error({ requestId: request.requestId, action: entry.action }, "Sales audit recording failed");
      });
    });
    next();
  };
}

function stableUuid(value: string): string {
  const hash = createHash("sha256").update(value).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
