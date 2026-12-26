import type { AuditEvent, AuditRecorder } from "../../../shared/contracts/audit-event.js";
import type { EmployeeRole } from "../../../shared/types/identifiers.js";

/** Employee/account data needed internally for credential verification. Never return this from HTTP routes. */
export interface EmployeeLoginRecord {
  readonly employeeId: number;
  readonly userId: string;
  readonly username: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: EmployeeRole;
  readonly firstName: string;
  readonly lastName: string;
  readonly accountActive: boolean;
  readonly employeeActive: boolean;
}

export interface EmployeeAuthorizationRecord {
  readonly employeeId: number;
  readonly userId: string;
  readonly username: string;
  readonly role: EmployeeRole;
  readonly accountActive: boolean;
  readonly employeeActive: boolean;
}

export interface EmployeeSummary {
  readonly employeeId: number;
  readonly userId: string;
  readonly username: string;
  readonly email: string;
  readonly role: EmployeeRole;
  readonly firstName: string;
  readonly lastName: string;
  /** Can sign in: neither the account nor the employee is inactive. */
  readonly isActive: boolean;
}

export interface NewEmployeeRecord {
  readonly username: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: EmployeeRole;
  readonly firstName: string;
  readonly lastName: string;
}

export interface CreatedEmployee {
  readonly employeeId: number;
  readonly userId: string;
}

/** What to change on an existing account; an omitted field stays as it is. */
export interface AccountChange {
  readonly role?: EmployeeRole;
  readonly active?: boolean;
}

/** Throws to refuse the change, or returns the audit events to store with it. No events means nothing changes. */
export type AccountChangeReview = (target: EmployeeAuthorizationRecord, otherActiveAdministrators: number) => readonly AuditEvent[];

/** A uniqueness conflict is a normal domain outcome; adapters should map DB unique violations to this error. */
export class EmployeeConflictError extends Error {
  constructor(message = "An employee with that username or email already exists.") {
    super(message);
    this.name = "EmployeeConflictError";
  }
}

/** Operations are asynchronous so an in-memory or PostgreSQL adapter can be injected without changing use cases. */
export interface EmployeeRepository {
  findLoginByUsername(username: string): Promise<EmployeeLoginRecord | null>;
  findAuthorizationByUserId(userId: string): Promise<EmployeeAuthorizationRecord | null>;
  listEmployees(): Promise<readonly EmployeeSummary[]>;
  /** Persists the employee and account together; implementations must make this operation atomic. */
  createEmployee(input: NewEmployeeRecord): Promise<CreatedEmployee>;
  /**
   * Reviews and applies a change, with its audit events, as one unit. Account changes must run one at a
   * time, so that two of them cannot each remove the other's last administrator. Null: no such employee.
   */
  updateAccount(employeeId: number, change: AccountChange, review: AccountChangeReview): Promise<EmployeeSummary | null>;
}

export interface EmployeeAuditEvent {
  readonly action: "LOGIN_FAILED" | "LOGIN_SUCCESS" | "CREATE_EMPLOYEE";
  readonly username?: string;
  readonly actorUserId?: string;
  readonly success: boolean;
  readonly occurredAt: string;
}

/** An audit log row: an Employees event, or one that Inventory or Sales recorded. */
export interface AuditLogEntry extends Omit<EmployeeAuditEvent, "action"> {
  readonly action: string;
  readonly resourceType?: string;
  readonly resourceId?: string;
}

/** The audit log of the whole system. Other modules add to it through `record`. */
export interface EmployeeAuditRepository extends AuditRecorder {
  append(event: EmployeeAuditEvent): Promise<void>;
  listRecent(limit: number): Promise<readonly AuditLogEntry[]>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, passwordHash: string): Promise<boolean>;
}

export interface EmployeesModuleDependencies {
  readonly employees: EmployeeRepository;
  readonly audit: EmployeeAuditRepository;
  readonly passwords: PasswordHasher;
}
