/** Something an employee did in a module. Employees stores these in its audit log. */
export interface AuditEvent {
  /** Recording the same ID again has no effect. */
  readonly eventId: string;
  readonly actorEmployeeId: string;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly occurredAt: string;
  readonly requestId: string;
  /** Defaults to success. */
  readonly outcome?: "success" | "failure";
  readonly summary: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AuditRecorder {
  record(event: AuditEvent): Promise<void>;
}
