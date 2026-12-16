import { Router } from "express";
import type { ModuleContext } from "../module-context.js";
import { establishVerifiedSession, destroyCurrentSession } from "../../shared/auth/session-controller.js";
import type { UserAuthorization, EmployeeRole } from "../../shared/types/identifiers.js";
import { employeePermissions } from "./permissions.js";
import { getCookieToken } from "../../http/sessions/cookies.js";
import { inventoryPermissions } from "../inventory/inventory-permissions.js";
import { salesPermissions } from "../sales/permissions.js";

type DemoEmployee = {
  readonly employeeId: number;
  readonly userId: string;
  username: string;
  password: string;
  role: EmployeeRole;
  firstName: string;
  lastName: string;
  email: string;
  isActive: boolean;
};

const employees: DemoEmployee[] = [
  { employeeId: 1, userId: "employee-1", username: "admin1", password: "pass123", role: "database_administrator", firstName: "Admin", lastName: "Root", email: "admin@beancounter.fi", isActive: true },
  { employeeId: 2, userId: "employee-2", username: "manager1", password: "pass123", role: "sales_manager", firstName: "Sanna", lastName: "Johtaja", email: "sanna.j@beancounter.fi", isActive: true },
  { employeeId: 3, userId: "employee-3", username: "warehouse1", password: "pass123", role: "warehouse_employee", firstName: "Mikko", lastName: "Varasto", email: "mikko.v@beancounter.fi", isActive: true },
  { employeeId: 4, userId: "employee-4", username: "cashier1", password: "pass123", role: "cashier", firstName: "Jordan", lastName: "Diaz", email: "jordan.diaz@beancounter.fi", isActive: true },
  { employeeId: 5, userId: "employee-5", username: "support1", password: "pass123", role: "customer_support", firstName: "Timo", lastName: "Tuki", email: "timo.t@beancounter.fi", isActive: true },
];

const roleLabels: Record<EmployeeRole, string> = {
  database_administrator: "Database Administrator",
  customer_support: "Customer Support",
  sales_manager: "Sales Manager",
  warehouse_employee: "Warehouse employee",
  cashier: "Cashier",
};
const roleByLabel = Object.fromEntries(Object.entries(roleLabels).map(([role, label]) => [label, role])) as Record<string, EmployeeRole>;
const auditLogs: Array<Record<string, unknown>> = [];
let nextEmployeeId = 6;

export function resolveEmployeeAuthorization(userId: string): UserAuthorization | null {
  const employee = employees.find((candidate) => candidate.userId === userId && candidate.isActive);
  if (!employee) return null;
  const permissions = employee.role === "database_administrator"
    ? [...Object.values(employeePermissions), ...Object.values(inventoryPermissions), ...Object.values(salesPermissions)]
    : employee.role === "sales_manager"
      ? [...Object.values(salesPermissions), employeePermissions.employeeRead, employeePermissions.employeeManage]
      : employee.role === "warehouse_employee"
        ? Object.values(inventoryPermissions)
        : employee.role === "cashier"
          ? Object.values(salesPermissions)
          : [];
  return { userId: employee.userId, roles: [employee.role], permissions };
}

function employeeRow(employee: DemoEmployee) {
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
export function createEmployeesRouter(context: ModuleContext): Router {
  const router = Router();
  const demoEnabled = context.config.environment === "development" && process.env.EMPLOYEES_DEMO_MODE === "true";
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
    const employee = employees.find((candidate) => candidate.username === body.username && candidate.password === body.password && candidate.isActive);
    if (!employee) {
      auditLogs.unshift({ action: "LOGIN_FAILED", username: body.username, success: false, created_at: new Date().toISOString() });
      response.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Invalid username or password." } });
      return;
    }
    try {
      await establishVerifiedSession(employee.userId, getCookieToken(request, context.config.session.cookieName) ?? undefined, response, context.config, context.sessions);
      auditLogs.unshift({ action: "LOGIN_SUCCESS", username: employee.username, success: true, created_at: new Date().toISOString() });
      response.json({ data: { user: { userId: employee.userId, employeeId: employee.employeeId, username: employee.username, role: roleLabels[employee.role] } } });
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

  router.get("/employees", ...manageEmployees, (_request, response) => {
    response.json({ data: employees.map(employeeRow) });
  });

  router.post("/employees", ...manageEmployees, (request, response) => {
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
    if (employees.some((employee) => employee.username === username || employee.email === email)) {
      response.status(409).json({ error: { code: "EMPLOYEE_CONFLICT", message: "Username or email already exists." } });
      return;
    }
    const employee: DemoEmployee = {
      employeeId: nextEmployeeId++, userId: `employee-${nextEmployeeId - 1}`,
      username: (username as string).trim(), password, role: role as EmployeeRole,
      firstName: (firstName as string).trim(), lastName: (lastName as string).trim(), email: (email as string).trim(), isActive: true,
    };
    employees.push(employee);
    auditLogs.unshift({ action: "CREATE_EMPLOYEE", username: request.auth?.userId, success: true, created_at: new Date().toISOString() });
    response.status(201).json({ data: { employeeId: employee.employeeId, userId: employee.userId } });
  });

  router.get("/audit-logs", context.authenticate, context.requirePermissions([employeePermissions.auditRead]), (_request, response) => {
    response.json({ data: auditLogs.slice(0, 100) });
  });
  return router;
}
