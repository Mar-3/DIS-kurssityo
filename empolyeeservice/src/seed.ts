import bcrypt from 'bcryptjs';
import { primaryPool } from './db';

/**
 * Populates the Employees database with demo accounts for each RBAC role,
 * 50 mock employees, and 500 historical audit log entries.
 *
 * @returns Promise<void>
 */
async function seed(): Promise<void> {
  console.log('Seeding Employees database...');
  const defaultHash = await bcrypt.hash('pass123', 10);

  // 1. Selkeät testikäyttäjät jokaiselle roolille (myös Figma-kuvien Jordan Diaz) // saa muokata rauhassa jne
  const demoUsers = [
    { first: 'Jordan', last: 'Diaz', email: 'jordan.diaz@beancounter.fi', user: 'cashier1', role: 'Cashier' },
    { first: 'Mikko', last: 'Varasto', email: 'mikko.v@beancounter.fi', user: 'warehouse1', role: 'Warehouse employee' },
    { first: 'Sanna', last: 'Johtaja', email: 'sanna.j@beancounter.fi', user: 'manager1', role: 'Sales Manager' },
    { first: 'Timo', last: 'Tuki', email: 'timo.t@beancounter.fi', user: 'support1', role: 'Customer Support' },
    { first: 'Admin', last: 'Root', email: 'admin@beancounter.fi', user: 'admin1', role: 'Database Administrator' },
  ];

  const userIds: number[] = [];

  for (const d of demoUsers) {
    const emp = await primaryPool.query(
      `INSERT INTO employees (first_name, last_name, email)
       VALUES ($1, $2, $3) ON CONFLICT (email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`,
      [d.first, d.last, d.email]
    );
    const acc = await primaryPool.query(
      `INSERT INTO user_accounts (employee_id, username, password_hash, role)
       VALUES ($1, $2, $3, $4) ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role RETURNING id`,
      [emp.rows[0].id, d.user, defaultHash, d.role]
    );
    userIds.push(acc.rows[0].id);
  }

  //generoidut työntekijät
  const roles = ['Cashier', 'Warehouse employee', 'Customer Support', 'Sales Manager'];
  for (let i = 1; i <= 50; i++) {
    const emp = await primaryPool.query(
      `INSERT INTO employees (first_name, last_name, email)
       VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [`Employee_${i}`, `Testinen_${i}`, `emp${i}@beancounter.fi`]
    );
    if (emp.rows[0]) {
      const acc = await primaryPool.query(
        `INSERT INTO user_accounts (employee_id, username, password_hash, role)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [emp.rows[0].id, `user_${i}`, defaultHash, roles[i % roles.length]]
      );
      userIds.push(acc.rows[0].id);
    }
  }

  //lokimerkinnät 
  const actions = [
    { action: 'LOGIN_SUCCESS', mod: 'Employees' },
    { action: 'COMPLETE_SALE', mod: 'Sales' },
    { action: 'RECEIVE_STOCK', mod: 'Inventory' },
    { action: 'UPDATE_PRODUCT_PRICE', mod: 'Inventory' },
    { action: 'REFUND_SALE', mod: 'Sales' },
  ];

  for (let i = 0; i < 500; i++) {
    const uid = userIds[i % userIds.length];
    const act = actions[i % actions.length];
    await primaryPool.query(
      `INSERT INTO audit_logs (user_id, action, target_module, details, success, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - ($6 || ' minutes')::interval)`,
      [
        uid,
        act.action,
        act.mod,
        JSON.stringify({ batch: 'seed', refId: 1000 + i }),
        i % 25 !== 0, //per 25 nii epäonnistuminen 
        i * 3,
      ]
    );
  }

  console.log('Seed complete! Demo logins (password: pass123): admin1, manager1, warehouse1, cashier1, support1');
  await primaryPool.end();
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});