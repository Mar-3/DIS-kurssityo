import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { primaryPool, standbyPool } from '../db';
import { requireAuth, requireRole, EmployeeRole } from '../middleware/rbac';
import { logAudit } from '../services/auditService';

const router = Router();

router.post('/login', async (req: Request, res: Response): Promise<void> => {
  const { username, password } = req.body;

  if (!username || !password) {
    res.status(400).json({ error: 'Username and password are required' });
    return;
  }

  const result = await standbyPool.query(
    `SELECT id, employee_id, username, password_hash, role, is_active
     FROM user_accounts WHERE username = $1`,
    [username]
  );

  const account = result.rows[0];
  if (!account || !account.is_active) {
    await logAudit({
      userId: account ? account.id : null,
      action: 'LOGIN_FAILED',
      targetModule: 'Employees',
      details: { username },
      success: false,
    });
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const validPassword = await bcrypt.compare(password, account.password_hash);
  if (!validPassword) {
    await logAudit({
      userId: account.id,
      action: 'LOGIN_FAILED',
      targetModule: 'Employees',
      details: { username },
      success: false,
    });
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  req.session.user = {
    userId: account.id,
    employeeId: account.employee_id,
    username: account.username,
    role: account.role as EmployeeRole,
  };

  await logAudit({
    userId: account.id,
    action: 'LOGIN_SUCCESS',
    targetModule: 'Employees',
    details: { role: account.role },
    success: true,
  });

  res.json({ message: 'Logged in', user: req.session.user });
});

router.post('/logout', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.session.user?.userId ?? null;
  req.session.destroy(() => {
    logAudit({
      userId,
      action: 'LOGOUT',
      targetModule: 'Employees',
      success: true,
    });
    res.json({ message: 'Logged out' });
  });
});

router.get(
  '/employees',
  requireRole(['Database Administrator', 'Sales Manager']),
  async (_req: Request, res: Response): Promise<void> => {
    const result = await standbyPool.query(
      'SELECT * FROM v_employee_directory ORDER BY employee_id ASC LIMIT 100'
    );
    res.json(result.rows);
  }
);

router.post(
  '/employees',
  requireRole(['Database Administrator', 'Sales Manager']),
  async (req: Request, res: Response): Promise<void> => {
    const { firstName, lastName, email, username, password, role } = req.body;
    const passwordHash = await bcrypt.hash(password, 10);

    const empRes = await primaryPool.query(
      `INSERT INTO employees (first_name, last_name, email)
       VALUES ($1, $2, $3) RETURNING id`,
      [firstName, lastName, email]
    );
    const employeeId = empRes.rows[0].id;

    const userRes = await primaryPool.query(
      `INSERT INTO user_accounts (employee_id, username, password_hash, role)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [employeeId, username, passwordHash, role]
    );

    await logAudit({
      userId: req.session.user!.userId,
      action: 'CREATE_EMPLOYEE',
      targetModule: 'Employees',
      details: { createdUsername: username, assignedRole: role },
      success: true,
    });

    res.status(201).json({ employeeId, userId: userRes.rows[0].id });
  }
);

router.get(
  '/audit-logs',
  requireRole(['Database Administrator']),
  async (_req: Request, res: Response): Promise<void> => {
    const result = await standbyPool.query(
      `SELECT a.id, a.action, a.target_module, a.details, a.success, a.created_at, u.username
       FROM audit_logs a
       LEFT JOIN user_accounts u ON a.user_id = u.id
       ORDER BY a.created_at DESC
       LIMIT 100`
    );
    res.json(result.rows);
  }
);

export default router;