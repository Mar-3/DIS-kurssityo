import { randomUUID } from "node:crypto";
import { clientExecutor, pgConstraint, pgErrorCode, type SqlExecutor } from "../../../../shared/database/postgres.js";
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
import type { AuditEvent } from "../../../../shared/contracts/audit-event.js";
import type { EmployeeRole } from "../../../../shared/types/identifiers.js";

type Row = Record<string, unknown>;

const EMPLOYEE_SELECT = `
  SELECT e.id AS employeeid, u.id AS userid, u.username, u.email, u.passwordhash,
         r.name AS role, e.firstname, COALESCE(e.lastname, '') AS lastname,
         u.status = 'active' AS accountactive, e.status = 'active' AS employeeactive
  FROM app.employee e
  JOIN app.role r ON r.id = e.roleid
  JOIN app.useraccount u ON u.employeeid = e.id`;

/** Employee and account records are committed together in the Employees database. */
export class PostgresEmployeeRepository implements EmployeeRepository, EmployeeAuditRepository {
  constructor(private readonly db: SqlExecutor) {}

  async findLoginByUsername(username: string): Promise<EmployeeLoginRecord | null> {
    const result = await this.db.query(`${EMPLOYEE_SELECT} WHERE lower(u.username) = lower($1)`, [username]);
    return result.rows[0] ? mapLogin(result.rows[0]) : null;
  }

  async findAuthorizationByUserId(userId: string): Promise<EmployeeAuthorizationRecord | null> {
    const employeeId = parseUserId(userId);
    if (employeeId === null) return null;
    const result = await this.db.query(`${EMPLOYEE_SELECT} WHERE e.id = $1`, [employeeId]);
    if (!result.rows[0]) return null;
    const row = result.rows[0];
    return {
      employeeId: Number(row.employeeid),
      userId: `employee-${String(row.employeeid)}`,
      username: String(row.username),
      role: row.role as EmployeeRole,
      accountActive: Boolean(row.accountactive),
      employeeActive: Boolean(row.employeeactive),
    };
  }

  async listEmployees(): Promise<readonly EmployeeSummary[]> {
    const result = await this.db.query(`${EMPLOYEE_SELECT} ORDER BY e.id`);
    return result.rows.map(mapSummary);
  }

  async updateAccount(employeeId: number, change: AccountChange, review: AccountChangeReview): Promise<EmployeeSummary | null> {
    return this.db.transaction(async (client) => {
      // One account change at a time, until commit; see EmployeeRepository.updateAccount.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('app.useraccount changes'))");
      const repository = new PostgresEmployeeRepository(clientExecutor(client));
      const target = await repository.findAuthorizationByUserId(`employee-${employeeId}`);
      if (!target) return null;
      const others = await client.query(
        `SELECT count(*) AS n FROM app.employee e
         JOIN app.role r ON r.id = e.roleid
         JOIN app.useraccount u ON u.employeeid = e.id
         WHERE r.name = 'database_administrator' AND e.status = 'active' AND u.status = 'active' AND e.id <> $1`,
        [employeeId],
      );
      const events = review(target, Number(others.rows[0]?.n));
      if (events.length > 0) {
        if (change.role !== undefined) {
          const updated = await client.query(
            "UPDATE app.employee SET roleid = r.id, updatedat = now() FROM app.role r WHERE r.name = $2 AND app.employee.id = $1",
            [employeeId, change.role],
          );
          if (!updated.rowCount) throw new Error(`Employee role '${change.role}' is not configured.`);
        }
        if (change.active !== undefined) {
          await client.query("UPDATE app.useraccount SET status = $2, updatedat = now() WHERE employeeid = $1", [employeeId, change.active ? "active" : "disabled"]);
        }
        for (const event of events) await repository.record(event);
      }
      const result = await client.query(`${EMPLOYEE_SELECT} WHERE e.id = $1`, [employeeId]);
      return mapSummary(result.rows[0]!);
    });
  }

  async createEmployee(input: NewEmployeeRecord): Promise<CreatedEmployee> {
    try {
      return await this.db.transaction(async (client) => {
        const role = await client.query<{ id: string }>("SELECT id FROM app.role WHERE name = $1", [input.role]);
        if (!role.rows[0]) throw new Error(`Employee role '${input.role}' is not configured.`);
        const insertedEmployee = await client.query<{ id: string }>(
          `INSERT INTO app.employee (firstname, lastname, roleid) VALUES ($1, $2, $3) RETURNING id`,
          [input.firstName, input.lastName, role.rows[0].id],
        );
        const employeeId = String(insertedEmployee.rows[0]?.id);
        await client.query(
          `INSERT INTO app.useraccount (employeeid, username, email, passwordhash)
           VALUES ($1, $2, $3, $4)`,
          [employeeId, input.username, input.email, input.passwordHash],
        );
        return { employeeId: Number(employeeId), userId: `employee-${employeeId}` };
      });
    } catch (error) {
      const constraint = pgConstraint(error);
      if (pgErrorCode(error) === "23505" && constraint && ["useraccount_username_key", "useraccount_email_key"].includes(constraint)) {
        throw new EmployeeConflictError();
      }
      throw error;
    }
  }

  async append(event: EmployeeAuditEvent): Promise<void> {
    const actorId = event.actorUserId ? parseUserId(event.actorUserId) : null;
    await this.db.query(
      `INSERT INTO app.auditrecord
         (eventid, actoremployeeid, action, resourcetype, resourceid, occurredat, outcome, summary)
       VALUES ($1, $2, $3, 'employee', $4, $5, $6, $7::jsonb)`,
      [randomUUID(), actorId, event.action, event.username ?? event.actorUserId ?? "unknown", event.occurredAt,
       event.success ? "success" : "failure", JSON.stringify({ username: event.username ?? null })],
    );
  }

  async record(event: AuditEvent): Promise<void> {
    await this.db.query(
      `INSERT INTO app.auditrecord
         (eventid, actoremployeeid, action, resourcetype, resourceid, occurredat, requestid, outcome, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (eventid) DO NOTHING`,
      [event.eventId, event.actorEmployeeId.replace(/^employee-/, ""), event.action.slice(0, 120), event.resourceType.slice(0, 80),
       event.resourceId.slice(0, 200), event.occurredAt, event.requestId, event.outcome ?? "success", JSON.stringify(event.summary)],
    );
  }

  async listRecent(limit: number): Promise<readonly AuditLogEntry[]> {
    const result = await this.db.query(
      `SELECT a.action, a.summary, a.outcome, a.occurredat, a.actoremployeeid, a.resourcetype, a.resourceid, u.username AS actorusername
       FROM app.auditrecord a LEFT JOIN app.useraccount u ON u.employeeid = a.actoremployeeid
       ORDER BY a.occurredat DESC, a.id DESC LIMIT $1`,
      [Math.max(0, Math.min(500, Math.floor(limit)))],
    );
    return result.rows.map((row: Row) => {
      const summary = typeof row.summary === "string" ? JSON.parse(row.summary) as Row : row.summary as Row;
      const actorId = row.actoremployeeid == null ? null : Number(row.actoremployeeid);
      const username = summary?.username ?? row.actorusername;
      return {
        action: String(row.action),
        ...(typeof username === "string" ? { username } : {}),
        ...(actorId === null ? {} : { actorUserId: `employee-${actorId}` }),
        success: row.outcome === "success",
        occurredAt: row.occurredat instanceof Date ? row.occurredat.toISOString() : String(row.occurredat),
        resourceType: String(row.resourcetype),
        resourceId: String(row.resourceid),
      };
    });
  }

  /** Seed the five documented demo identities without replacing existing account data. */
  async ensureDemoAccounts(hashPassword: (password: string) => string): Promise<void> {
    const demo = [
      ["admin1", "admin@beancounter.fi", "Admin", "Root", "database_administrator"],
      ["manager1", "sanna.j@beancounter.fi", "Sanna", "Johtaja", "sales_manager"],
      ["warehouse1", "mikko.v@beancounter.fi", "Mikko", "Varasto", "warehouse_employee"],
      ["cashier1", "jordan.diaz@beancounter.fi", "Jordan", "Diaz", "cashier"],
      ["support1", "timo.t@beancounter.fi", "Timo", "Tuki", "customer_support"],
    ] as const;
    await this.db.transaction(async (client) => {
      for (const [username, email, firstName, lastName, roleName] of demo) {
        const existing = await client.query("SELECT 1 FROM app.useraccount WHERE username = $1 OR email = $2", [username, email]);
        if (existing.rowCount) continue;
        const role = await client.query<{ id: string }>("SELECT id FROM app.role WHERE name = $1", [roleName]);
        if (!role.rows[0]) throw new Error(`Employee role '${roleName}' is not configured.`);
        const employee = await client.query<{ id: string }>(
          "INSERT INTO app.employee (firstname, lastname, roleid) VALUES ($1, $2, $3) RETURNING id",
          [firstName, lastName, role.rows[0].id],
        );
        await client.query(
          "INSERT INTO app.useraccount (employeeid, username, email, passwordhash) VALUES ($1, $2, $3, $4)",
          [employee.rows[0]?.id, username, email, hashPassword("pass123")],
        );
      }
    });
  }
}

function parseUserId(userId: string): number | null {
  const match = /^employee-(\d+)$/.exec(userId);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

function mapSummary(row: Row): EmployeeSummary {
  return {
    employeeId: Number(row.employeeid),
    userId: `employee-${String(row.employeeid)}`,
    username: String(row.username),
    email: String(row.email),
    role: row.role as EmployeeRole,
    firstName: String(row.firstname),
    lastName: String(row.lastname),
    isActive: Boolean(row.accountactive) && Boolean(row.employeeactive),
  };
}

function mapLogin(row: Row): EmployeeLoginRecord {
  return {
    employeeId: Number(row.employeeid),
    userId: `employee-${String(row.employeeid)}`,
    username: String(row.username),
    email: String(row.email),
    passwordHash: String(row.passwordhash),
    role: row.role as EmployeeRole,
    firstName: String(row.firstname),
    lastName: String(row.lastname),
    accountActive: Boolean(row.accountactive),
    employeeActive: Boolean(row.employeeactive),
  };
}
