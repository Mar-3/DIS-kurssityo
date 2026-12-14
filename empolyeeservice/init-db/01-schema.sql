-- Docker verkossa
ALTER SYSTEM SET listen_addresses = '*';

CREATE TABLE IF NOT EXISTS employees (
    id SERIAL PRIMARY KEY,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    email VARCHAR(150) UNIQUE NOT NULL,
    hired_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_accounts (
    id SERIAL PRIMARY KEY,
    employee_id INT UNIQUE REFERENCES employees(id) ON DELETE CASCADE,
    username VARCHAR(80) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL CHECK (
        role IN (
            'Database Administrator',
            'Customer Support',
            'Sales Manager',
            'Warehouse employee',
            'Cashier'
        )
    ),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id SERIAL PRIMARY KEY,
    user_id INT REFERENCES user_accounts(id) ON DELETE SET NULL,
    action VARCHAR(100) NOT NULL,
    target_module VARCHAR(50) NOT NULL, -- 'Employees', 'Sales', 'Inventory'
    details JSONB,
    success BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE OR REPLACE VIEW v_employee_directory AS
SELECT
    e.id AS employee_id,
    e.first_name,
    e.last_name,
    e.email,
    u.id AS user_id,
    u.username,
    u.role,
    u.is_active
FROM employees e
JOIN user_accounts u ON e.id = u.employee_id;