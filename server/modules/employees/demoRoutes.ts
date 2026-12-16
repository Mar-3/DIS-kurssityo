import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { EmployeeRole } from './middleware/rbac.js';

type DemoAccount = {
  userId: number;
  employeeId: number;
  username: string;
  password: string;
  role: EmployeeRole;
  firstName: string;
  lastName: string;
  email: string;
  isActive: boolean;
};

type DemoAuditLog = {
  id: number;
  action: string;
  target_module: string;
  details: Record<string, unknown>;
  success: boolean;
  created_at: string;
  username: string | null;
};

const demoAccounts: DemoAccount[] = [
  { userId: 1, employeeId: 1, username: 'admin1', password: 'pass123', role: 'Database Administrator', firstName: 'Admin', lastName: 'Root', email: 'admin@beancounter.fi', isActive: true },
  { userId: 2, employeeId: 2, username: 'manager1', password: 'pass123', role: 'Sales Manager', firstName: 'Sanna', lastName: 'Johtaja', email: 'sanna.j@beancounter.fi', isActive: true },
  { userId: 3, employeeId: 3, username: 'warehouse1', password: 'pass123', role: 'Warehouse employee', firstName: 'Mikko', lastName: 'Varasto', email: 'mikko.v@beancounter.fi', isActive: true },
  { userId: 4, employeeId: 4, username: 'cashier1', password: 'pass123', role: 'Cashier', firstName: 'Jordan', lastName: 'Diaz', email: 'jordan.diaz@beancounter.fi', isActive: true },
  { userId: 5, employeeId: 5, username: 'support1', password: 'pass123', role: 'Customer Support', firstName: 'Timo', lastName: 'Tuki', email: 'timo.t@beancounter.fi', isActive: true },
];

const demoAuditLogs: DemoAuditLog[] = [];
const roles: EmployeeRole[] = [
  'Database Administrator',
  'Customer Support',
  'Sales Manager',
  'Warehouse employee',
  'Cashier',
];
let nextUserId = 6;
let nextEmployeeId = 6;
let nextAuditId = 1;

function addAuditLog(
  action: string,
  username: string | null,
  details: Record<string, unknown> = {},
  success = true,
): void {
  demoAuditLogs.unshift({
    id: nextAuditId++,
    action,
    target_module: 'Employees',
    details,
    success,
    created_at: new Date().toISOString(),
    username,
  });
}

function requireDemoAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

function requireDemoRole(allowedRoles: EmployeeRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(user.role)) {
      addAuditLog('UNAUTHORIZED_ACCESS_ATTEMPT', user.username, {
        path: req.originalUrl,
        role: user.role,
        required: allowedRoles,
      }, false);
      res.status(403).json({ error: 'Forbidden: insufficient role permissions' });
      return;
    }
    next();
  };
}

function employeeRow(account: DemoAccount) {
  return {
    employee_id: account.employeeId,
    first_name: account.firstName,
    last_name: account.lastName,
    email: account.email,
    username: account.username,
    role: account.role,
    is_active: account.isActive,
  };
}

export function createDemoEmployeeRouter(): Router {
  const router = Router();

  router.post('/login', (req: Request, res: Response): void => {
    const { username, password } = req.body as { username?: string; password?: string };
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const account = demoAccounts.find((candidate) => candidate.username === username);
    if (!account || !account.isActive || account.password !== password) {
      addAuditLog('LOGIN_FAILED', account?.username ?? null, { username }, false);
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    req.session.user = {
      userId: account.userId,
      employeeId: account.employeeId,
      username: account.username,
      role: account.role,
    };
    addAuditLog('LOGIN_SUCCESS', account.username, { role: account.role });
    res.json({ message: 'Logged in', user: req.session.user });
  });

  router.post('/logout', requireDemoAuth, (req: Request, res: Response, next: NextFunction): void => {
    const username = req.session.user?.username ?? null;
    req.session.destroy((error) => {
      if (error) {
        next(error);
        return;
      }
      addAuditLog('LOGOUT', username);
      res.json({ message: 'Logged out' });
    });
  });

  router.get(
    '/employees',
    requireDemoRole(['Database Administrator', 'Sales Manager']),
    (_req: Request, res: Response): void => {
      res.json(demoAccounts.map(employeeRow));
    },
  );

  router.post(
    '/employees',
    requireDemoRole(['Database Administrator', 'Sales Manager']),
    (req: Request, res: Response): void => {
      const { firstName, lastName, email, username, password, role } = req.body as Record<string, unknown>;
      if (
        typeof firstName !== 'string' || !firstName.trim()
        || typeof lastName !== 'string' || !lastName.trim()
        || typeof email !== 'string' || !email.trim()
        || typeof username !== 'string' || !username.trim()
        || typeof password !== 'string' || password.length < 8
        || typeof role !== 'string' || !roles.includes(role as EmployeeRole)
      ) {
        res.status(400).json({ error: 'Valid employee details are required' });
        return;
      }
      if (demoAccounts.some((account) => account.username === username || account.email === email)) {
        res.status(409).json({ error: 'Username or email already exists' });
        return;
      }

      const account: DemoAccount = {
        userId: nextUserId++,
        employeeId: nextEmployeeId++,
        username,
        password,
        role: role as EmployeeRole,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        isActive: true,
      };
      demoAccounts.push(account);
      addAuditLog('CREATE_EMPLOYEE', req.session.user?.username ?? null, {
        createdUsername: account.username,
        assignedRole: account.role,
      });
      res.status(201).json({ employeeId: account.employeeId, userId: account.userId });
    },
  );

  router.get(
    '/audit-logs',
    requireDemoRole(['Database Administrator']),
    (_req: Request, res: Response): void => {
      res.json(demoAuditLogs.slice(0, 100));
    },
  );

  return router;
}
