import { Request, Response, NextFunction } from 'express';
import { logAudit } from '../services/auditService';

export type EmployeeRole =
  | 'Database Administrator'
  | 'Customer Support'
  | 'Sales Manager'
  | 'Warehouse employee'
  | 'Cashier';

export interface SessionUser {
  userId: number;
  employeeId: number;
  username: string;
  role: EmployeeRole;
}

declare module 'express-session' {
  interface SessionData {
    user?: SessionUser;
  }
}

/**
 * Express middleware verifying that the request has an active authenticated session.
 *
 * @param req - Express request containing session data.
 * @param res - Express response (returns 401 if unauthenticated).
 * @param next - Next middleware function.
 * @returns void
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

/**
 * Factory creating an Express middleware that enforces Role-Based Access Control (RBAC).
 * Logs unauthorized access attempts to the audit log.
 *
 * @param allowedRoles - Array of EmployeeRole strings permitted to access the endpoint.
 * @returns Express middleware function checking req.session.user.role.
 */
export function requireRole(allowedRoles: EmployeeRole[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const user = req.session.user;

    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(user.role)) {
      await logAudit({
        userId: user.userId,
        action: 'UNAUTHORIZED_ACCESS_ATTEMPT',
        targetModule: 'Employees',
        details: { path: req.originalUrl, role: user.role, required: allowedRoles },
        success: false,
      });
      res.status(403).json({ error: 'Forbidden: insufficient role permissions' });
      return;
    }

    next();
  };
}