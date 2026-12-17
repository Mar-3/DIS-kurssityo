INSERT INTO app.role (name)
VALUES ('database_administrator'), ('customer_support'), ('sales_manager'), ('warehouse_employee'), ('cashier')
ON CONFLICT (name) DO NOTHING;

-- Retained legacy demo records. Their placeholder hashes are not valid production credentials.
INSERT INTO app.useraccount (username, email, passwordhash)
VALUES
    ('admin', 'admin@beancounter.com', 'AAAAAAXXXX'),
    ('worker', 'worker@beancounter.com', 'AAAAAAXXXXyyy')
ON CONFLICT (username) DO NOTHING;
