-- What the API may do in the Inventory database. Safe to run again.
\set app_role inventory_application
BEGIN;
\ir login-role.sql
GRANT SELECT, INSERT, UPDATE ON app.product, app.location, app.supplier, app.supplyorder, app.supplyorderproduct,
    app.processedsaleevent, app.catalogoutbox TO inventory_application;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.productlocation, app.productsupplier TO inventory_application;
GRANT SELECT, INSERT, DELETE ON app.stockreservation TO inventory_application;
-- Stock and delivery history can be added and read, never changed or removed.
GRANT SELECT, INSERT ON app.stockmovement, app.deliveryreceipt, app.deliveryreceiptitem TO inventory_application;
COMMIT;
