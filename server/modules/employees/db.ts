import { Pool } from 'pg';

const primaryPort = process.env.EMPLOYEES_PRIMARY_PORT || '5433';
const standbyPort = process.env.EMPLOYEES_STANDBY_PORT || '5434';

export const primaryPool = new Pool({
  connectionString:
    process.env.EMPLOYEES_PRIMARY_URL ||
    `postgresql://admin:secretpassword@localhost:${primaryPort}/employees_db`,
});

export const standbyPool = new Pool({
  connectionString:
    process.env.EMPLOYEES_STANDBY_URL ||
    `postgresql://admin:secretpassword@localhost:${standbyPort}/employees_db`,
});
