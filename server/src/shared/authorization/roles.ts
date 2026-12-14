import type { EmployeeRole } from "../types/identifiers.js";

export const employeeRoles = [
  "database_administrator",
  "customer_support",
  "sales_manager",
  "warehouse_employee",
  "cashier",
] as const satisfies readonly EmployeeRole[];
