import { Router } from "express";
import type { ModuleContext } from "../module-context.js";
import { establishVerifiedSession, destroyCurrentSession } from "../../shared/auth/session-controller.js";
import type { UserAuthorization, EmployeeRole } from "../../shared/types/identifiers.js";
import { employeePermissions } from "./permissions.js";
import { getCookieToken } from "../../http/sessions/cookies.js";
import { inventoryPermissions } from "../inventory/inventory-permissions.js";
import { salesPermissions } from "../sales/permissions.js";
import { LoginLimiter } from "./application/login-limiter.js";
import { NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { reviewAccountChange } from "./application/account-rules.js";
import { EmployeeConflictError } from "./application/ports.js";
import type { EmployeeRepository, EmployeeSummary, EmployeesModuleDependencies } from "./application/ports.js";

const roleLabels: Record<EmployeeRole, string> = {
  database_administrator: "Database Administrator",
  customer_support: "Customer Support",
  sales_manager: "Sales Manager",
  warehouse_employee: "Warehouse employee",
  cashier: "Cashier",
};
// TODO(E-04/E-11/E-13): Move role grants to an Employees-owned permission catalog.
const roleByLabel = Object.fromEntries(Object.entries(roleLabels).map(([role, label]) => [label, role])) as Record<string, EmployeeRole>;

/** Read-only: support looks up orders, receipts and products for customers but changes nothing. */
const customerSupportPermissions = [
  salesPermissions.productRead,
  salesPermissions.orderRead,
  salesPermissions.receiptRead,
  inventoryPermissions.productsRead,
  inventoryPermissions.suppliersRead,
];

/** Managers maintain products and prices. Supplier data is read-only for them; stock and ordering stay with the warehouse. */
const salesManagerPermissions = [
  ...Object.values(salesPermissions),
  employeePermissions.employeeRead,
  employeePermissions.employeeManage,
  inventoryPermissions.productsRead,
  inventoryPermissions.productsManage,
  inventoryPermissions.pricesManage,
  inventoryPermissions.suppliersRead,
];

export async function resolveEmployeeAuthorization(userId: string, repository: EmployeeRepository): Promise<UserAuthorization | null> {
  const employee = await repository.findAuthorizationByUserId(userId);
  if (!employee || !employee.accountActive || !employee.employeeActive) return null;
  const permissions = employee.role === "database_administrator"
    ? [...Object.values(employeePermissions), ...Object.values(inventoryPermissions), ...Object.values(salesPermissions)]
    : employee.role === "sales_manager"
      ? salesManagerPermissions
      : employee.role === "warehouse_employee"
        ? Object.values(inventoryPermissions)
        : employee.role === "cashier"
          ? Object.values(salesPermissions)
          : employee.role === "customer_support"
            ? customerSupportPermissions
            : [];
  return { userId: employee.userId, employeeId: String(employee.employeeId), roles: [employee.role], permissions };
}

function employeeRow(employee: EmployeeSummary) {
  return {
    employee_id: employee.employeeId,
    first_name: employee.firstName,
    last_name: employee.lastName,
    email: employee.email,
    username: employee.username,
    role: roleLabels[employee.role],
    is_active: employee.isActive,
  };
}

/** Employee-owned routes are composed here as the module is implemented. */
export function createEmployeesRouter(context: ModuleContext, dependencies: EmployeesModuleDependencies): Router {
  const router = Router();
  const demoEnabled = context.config.environment === "development" && process.env.EMPLOYEES_DEMO_MODE === "true";
  const loginLimiter = new LoginLimiter();
  const manageEmployees = [context.authenticate, context.requirePermissions([employeePermissions.employeeManage])];

  router.post("/login", async (request, response, next) => {
    if (!demoEnabled) {
      response.status(404).json({ error: { code: "NOT_FOUND", message: "Employee demo login is disabled." } });
      return;
    }
    const body = request.body as { username?: unknown; password?: unknown };
    if (typeof body.username !== "string" || typeof body.password !== "string") {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Username and password are required." } });
      return;
    }
    const waitSeconds = loginLimiter.begin(body.username);
    if (waitSeconds > 0) {
      context.logger.security({ username: body.username.slice(0, 200) }, "Sign-in refused after too many failed attempts");
      const minutes = Math.ceil(waitSeconds / 60);
      response.setHeader("Retry-After", String(waitSeconds));
      response.status(429).json({ error: { code: "TOO_MANY_ATTEMPTS", message: `Too many failed sign-in attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.` } });
      return;
    }
    let checked = false;
    try {
      const employee = await dependencies.employees.findLoginByUsername(body.username);
      const valid = employee !== null
        && employee.accountActive
        && employee.employeeActive
        && await dependencies.passwords.verify(body.password, employee.passwordHash);
      checked = true;
      if (!valid || !employee) {
        await dependencies.audit.append({ action: "LOGIN_FAILED", username: body.username, success: false, occurredAt: new Date().toISOString() });
        response.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Invalid username or password." } });
        return;
      }
      loginLimiter.succeeded(body.username);
      await establishVerifiedSession(employee.userId, getCookieToken(request, context.config.session.cookieName) ?? undefined, response, context.config, context.sessions);
      await dependencies.audit.append({ action: "LOGIN_SUCCESS", username: employee.username, actorUserId: employee.userId, success: true, occurredAt: new Date().toISOString() });
      response.json({ data: { user: { userId: employee.userId, employeeId: employee.employeeId, username: employee.username, role: roleLabels[employee.role] } } });
    } catch (error) {
      if (!checked) loginLimiter.undo(body.username);
      next(error);
    }
  });

  router.get("/session", context.authenticate, async (request, response, next) => {
    try {
      const userId = request.auth?.userId;
      if (!userId || !request.auth) {
        response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
        return;
      }
      const employee = await dependencies.employees.findAuthorizationByUserId(userId);
      if (!employee || !employee.accountActive || !employee.employeeActive) {
        response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
        return;
      }
      response.json({ data: { user: {
        userId: employee.userId,
        employeeId: String(employee.employeeId),
        username: employee.username,
        role: roleLabels[employee.role],
        roles: request.auth.roles,
        permissions: request.auth.permissions,
      } } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/logout", context.authenticate, async (request, response, next) => {
    try {
      await destroyCurrentSession(request, response, context.config, context.sessions, context.logger);
      response.json({ data: { message: "Logged out." } });
    } catch (error) {
      next(error);
    }
  });

  router.get("/employees", ...manageEmployees, async (_request, response, next) => {
    try {
      response.json({ data: (await dependencies.employees.listEmployees()).map(employeeRow) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/employees", ...manageEmployees, async (request, response, next) => {
    const body = request.body as Record<string, unknown>;
    const { firstName, lastName, email, username, password } = body;
    const role = typeof body.role === "string" ? roleByLabel[body.role] ?? body.role : body.role;
    const allowedRoles = Object.keys(roleLabels) as EmployeeRole[];
    if ([firstName, lastName, email, username].some((value) => typeof value !== "string" || !value.trim())
      || typeof password !== "string" || password.length < 8
      || typeof role !== "string" || !allowedRoles.includes(role as EmployeeRole)) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Valid employee details are required." } });
      return;
    }
    // Otherwise anyone who manages employees could give themselves full access.
    if (role === "database_administrator" && !request.auth?.roles.includes("database_administrator")) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "Only a database administrator can create an administrator account." } });
      return;
    }
    try {
      const employee = await dependencies.employees.createEmployee({
        username: (username as string).trim(),
        email: (email as string).trim(),
        passwordHash: await dependencies.passwords.hash(password),
        role: role as EmployeeRole,
        firstName: (firstName as string).trim(),
        lastName: (lastName as string).trim(),
      });
      await dependencies.audit.append({
        action: "CREATE_EMPLOYEE",
        ...(request.auth?.userId ? { actorUserId: request.auth.userId } : {}),
        success: true,
        occurredAt: new Date().toISOString(),
      });
      response.status(201).json({ data: employee });
    } catch (error) {
      if (error instanceof EmployeeConflictError) {
        response.status(409).json({ error: { code: "EMPLOYEE_CONFLICT", message: error.message } });
        return;
      }
      next(error);
    }
  });

  router.patch("/employees/:employeeId", ...manageEmployees, async (request, response, next) => {
    try {
      const actor = request.auth!;
      const body = (request.body ?? {}) as Record<string, unknown>;
      const role = typeof body.role === "string" ? roleByLabel[body.role] ?? body.role : body.role;
      if (role !== undefined && !Object.hasOwn(roleLabels, String(role))) throw new ValidationError([{ field: "role", issue: "Must be an existing role." }]);
      if (body.active !== undefined && typeof body.active !== "boolean") throw new ValidationError([{ field: "active", issue: "Must be true or false." }]);
      if (role === undefined && body.active === undefined) throw new ValidationError([{ issue: "Give a role or an active status to change." }]);
      const change = {
        ...(role === undefined ? {} : { role: role as EmployeeRole }),
        ...(body.active === undefined ? {} : { active: body.active }),
      };
      const id = String(request.params.employeeId);
      const employee = /^\d{1,15}$/.test(id)
        ? await dependencies.employees.updateAccount(Number(id), change, (target, otherActiveAdministrators) =>
          reviewAccountChange(actor, request.requestId, change, target, otherActiveAdministrators))
        : null;
      if (!employee) throw new NotFoundError("Employee not found.");
      response.json({ data: { employee: employeeRow(employee) } });
    } catch (error) {
      next(error);
    }
  });

  // TODO(E-18/E-22): Add bounded audit filters/pagination and enforce durable append-only audit storage.
  router.get("/audit-logs", context.authenticate, context.requirePermissions([employeePermissions.auditRead]), async (_request, response, next) => {
    try {
      const events = await dependencies.audit.listRecent(100);
      response.json({ data: events.map((event) => ({
        action: event.action,
        username: event.username,
        actor_user_id: event.actorUserId,
        success: event.success,
        resource_type: event.resourceType,
        resource_id: event.resourceId,
        created_at: event.occurredAt,
      })) });
    } catch (error) {
      next(error);
    }
  });
  return router;
}

export { EmployeeConflictError };
export type {
  AuditLogEntry,
  CreatedEmployee,
  EmployeeAuditEvent,
  EmployeeAuditRepository,
  EmployeeAuthorizationRecord,
  EmployeeLoginRecord,
  EmployeeRepository,
  EmployeeSummary,
  EmployeesModuleDependencies,
  NewEmployeeRecord,
  PasswordHasher,
} from "./application/ports.js";
export { ScryptPasswordHasher } from "./application/password-hasher.js";
export { InMemoryEmployeeRepository } from "./infrastructure/memory/employee.repository.js";
export { PostgresEmployeeRepository } from "./infrastructure/postgres/employee.repository.js";
