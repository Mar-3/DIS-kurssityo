-- What the API may do in the Sales database. Safe to run again.
\set app_role sales_application
BEGIN;
\ir login-role.sql
GRANT SELECT, INSERT, UPDATE ON app.customer, app.customerorder, app.payment, app.salesoutbox TO sales_application;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.cart TO sales_application;
-- Order lines and receipts are sale-time snapshots: added and read, never changed or removed.
GRANT SELECT, INSERT ON app.orderitem, app.receipt TO sales_application;
-- The catalog is written only by logical replication from Inventory.
GRANT SELECT ON app.product TO sales_application;
COMMIT;
