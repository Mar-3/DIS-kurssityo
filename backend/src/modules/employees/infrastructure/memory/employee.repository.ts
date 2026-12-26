import type { AuditEvent } from "../../../../shared/contracts/audit-event.js";
import type { EmployeeRole } from "../../../../shared/types/identifiers.js";
import { hashDemoPassword } from "../../application/password-hasher.js";
import { EmployeeConflictError } from "../../application/ports.js";
import type {
  AccountChange,
  AccountChangeReview,
  AuditLogEntry,
  CreatedEmployee,
  EmployeeAuditEvent,
  EmployeeAuditRepository,
  EmployeeAuthorizationRecord,
  EmployeeLoginRecord,
  EmployeeRepository,
  EmployeeSummary,
  NewEmployeeRecord,
} from "../../application/ports.js";

/** Development storage only, so old entries are dropped instead of growing until restart. */
const MAX_AUDIT_ENTRIES = 1_000;

type EmployeeAccountRecord = { -readonly [Key in keyof EmployeeLoginRecord]: EmployeeLoginRecord[Key] };

const demoAccounts: EmployeeAccountRecord[] = [
  { employeeId: 1, userId: "employee-1", username: "admin1", passwordHash: hashDemoPassword("pass123"), role: "database_administrator", firstName: "Admin", lastName: "Root", email: "admin@beancounter.fi", accountActive: true, employeeActive: true },
  { employeeId: 2, userId: "employee-2", username: "manager1", passwordHash: hashDemoPassword("pass123"), role: "sales_manager", firstName: "Sanna", lastName: "Johtaja", email: "sanna.j@beancounter.fi", accountActive: true, employeeActive: true },
  { employeeId: 3, userId: "employee-3", username: "warehouse1", passwordHash: hashDemoPassword("pass123"), role: "warehouse_employee", firstName: "Mikko", lastName: "Varasto", email: "mikko.v@beancounter.fi", accountActive: true, employeeActive: true },
  { employeeId: 4, userId: "employee-4", username: "cashier1", passwordHash: hashDemoPassword("pass123"), role: "cashier", firstName: "Jordan", lastName: "Diaz", email: "jordan.diaz@beancounter.fi", accountActive: true, employeeActive: true },
  { employeeId: 5, userId: "employee-5", username: "support1", passwordHash: hashDemoPassword("pass123"), role: "customer_support", firstName: "Timo", lastName: "Tuki", email: "timo.t@beancounter.fi", accountActive: true, employeeActive: true },
];

export class InMemoryEmployeeRepository implements EmployeeRepository, EmployeeAuditRepository {
  private readonly accounts: EmployeeAccountRecord[];
  private readonly auditEvents: Array<AuditLogEntry & { readonly eventId?: string }> = [];
  private nextEmployeeId: number;

  constructor(seed: readonly EmployeeLoginRecord[] = demoAccounts) {
    this.accounts = seed.map((account) => ({ ...account }));
    this.nextEmployeeId = Math.max(0, ...this.accounts.map(({ employeeId }) => employeeId)) + 1;
  }

  async findLoginByUsername(username: string): Promise<EmployeeLoginRecord | null> {
    const account = this.accounts.find((candidate) => candidate.username.toLowerCase() === username.toLowerCase());
    return account ? { ...account } : null;
  }

  async findAuthorizationByUserId(userId: string): Promise<EmployeeAuthorizationRecord | null> {
    const account = this.accounts.find((candidate) => candidate.userId === userId);
    if (!account) return null;
    const { employeeId, username, role, accountActive, employeeActive } = account;
    return { employeeId, userId, username, role, accountActive, employeeActive };
  }

  async listEmployees(): Promise<readonly EmployeeSummary[]> {
    return this.accounts.map(toSummary);
  }

  // Nothing is awaited before the change is made, so two changes cannot interleave.
  async updateAccount(employeeId: number, change: AccountChange, review: AccountChangeReview): Promise<EmployeeSummary | null> {
    const account = this.accounts.find((candidate) => candidate.employeeId === employeeId);
    if (!account) return null;
    const otherAdministrators = this.accounts.filter((other) => other !== account && other.role === "database_administrator"
      && other.accountActive && other.employeeActive);
    const events = review({ ...account }, otherAdministrators.length);
    if (events.length > 0) {
      if (change.role !== undefined) account.role = change.role;
      if (change.active !== undefined) account.accountActive = change.active;
      for (const event of events) await this.record(event);
    }
    return toSummary(account);
  }

  async createEmployee(input: NewEmployeeRecord): Promise<CreatedEmployee> {
    const conflict = this.accounts.some((account) => account.username.toLowerCase() === input.username.toLowerCase()
      || account.email.toLowerCase() === input.email.toLowerCase());
    if (conflict) throw new EmployeeConflictError();
    const employeeId = this.nextEmployeeId++;
    const userId = `employee-${employeeId}`;
    this.accounts.push({
      employeeId,
      userId,
      username: input.username,
      email: input.email,
      passwordHash: input.passwordHash,
      role: input.role as EmployeeRole,
      firstName: input.firstName,
      lastName: input.lastName,
      accountActive: true,
      employeeActive: true,
    });
    return { employeeId, userId };
  }

  async append(event: EmployeeAuditEvent): Promise<void> {
    this.addAuditEntry({ ...event });
  }

  async record(event: AuditEvent): Promise<void> {
    if (this.auditEvents.some((entry) => entry.eventId === event.eventId)) return;
    const actor = this.accounts.find((account) => String(account.employeeId) === event.actorEmployeeId || account.userId === event.actorEmployeeId);
    this.addAuditEntry({
      eventId: event.eventId,
      action: event.action,
      ...(actor ? { username: actor.username, actorUserId: actor.userId } : {}),
      success: event.outcome !== "failure",
      occurredAt: event.occurredAt,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
    });
  }

  private addAuditEntry(entry: AuditLogEntry & { readonly eventId?: string }): void {
    this.auditEvents.unshift(entry);
    if (this.auditEvents.length > MAX_AUDIT_ENTRIES) this.auditEvents.length = MAX_AUDIT_ENTRIES;
  }

  async listRecent(limit: number): Promise<readonly AuditLogEntry[]> {
    return this.auditEvents.slice(0, Math.max(0, limit)).map((event) => ({ ...event }));
  }
}

function toSummary({ employeeId, userId, username, email, role, firstName, lastName, accountActive, employeeActive }: EmployeeAccountRecord): EmployeeSummary {
  return { employeeId, userId, username, email, role, firstName, lastName, isActive: accountActive && employeeActive };
}
