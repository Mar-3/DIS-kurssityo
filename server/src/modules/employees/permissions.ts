import { definePermission } from "../../shared/authorization/permissions.js";

export const employeePermissions = {
  employeeRead: definePermission("employees.accounts.read"),
  employeeManage: definePermission("employees.accounts.manage"),
  auditRead: definePermission("employees.audit.read"),
} as const;
