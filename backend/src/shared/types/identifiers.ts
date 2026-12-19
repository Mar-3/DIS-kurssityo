export type ModuleName = "employees" | "inventory" | "sales";
export type EmployeeRole =
  | "database_administrator"
  | "customer_support"
  | "sales_manager"
  | "warehouse_employee"
  | "cashier";

export type Permission = string & { readonly __permission: unique symbol };

export interface UserAuthorization {
  readonly userId: string;
  /** Stable Employees-owned ID used for module records and audit attribution. */
  readonly employeeId?: string;
  readonly roles: readonly EmployeeRole[];
  readonly permissions: readonly Permission[];
}

export interface AuthenticatedUserContext extends UserAuthorization {
  readonly sessionIssuedAt: Date;
  readonly sessionExpiresAt: Date;
}

export interface RequestContext {
  readonly requestId: string;
  readonly auth?: AuthenticatedUserContext;
}
