import { Pool } from 'pg';

export const primaryPool = new Pool({
  connectionString:
    process.env.EMPLOYEES_PRIMARY_URL ||
    'postgresql://admin:secretpassword@localhost:5433/employees_db',
});

export const standbyPool = new Pool({
  connectionString:
    process.env.EMPLOYEES_STANDBY_URL ||
    'postgresql://admin:secretpassword@localhost:5434/employees_db',
});