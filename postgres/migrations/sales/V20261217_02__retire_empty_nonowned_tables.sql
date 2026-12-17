BEGIN;
DO $guard$
DECLARE table_name TEXT; has_rows BOOLEAN; fk RECORD;
BEGIN
    IF current_setting('app.ownership_migration_approved', true) IS DISTINCT FROM 'yes'
       OR coalesce(current_setting('app.ownership_backup_reference', true), '') = '' THEN
        RAISE EXCEPTION 'Ownership cleanup requires reviewed approval and a verified backup reference.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.schemamigrations WHERE version = 'V20261217_01__prepare_owned_schema') THEN
        RAISE EXCEPTION 'Apply the Sales V20261217_01 migration first.';
    END IF;
    FOREACH table_name IN ARRAY ARRAY['useraccount', 'employee', 'rolepermissionlink', 'role', 'location', 'supplier', 'supplyorder', 'supplyorderproduct'] LOOP
        IF to_regclass(format('app.%I', table_name)) IS NOT NULL THEN
            EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.%I LIMIT 1)', table_name) INTO has_rows;
            IF has_rows THEN RAISE EXCEPTION 'app.% still contains rows; preserve/transfer and verify them before cleanup.', table_name; END IF;
        END IF;
    END LOOP;

    -- Retain handleremployeeid, roleid, and orderitem.productid as scalar IDs.
    -- These become application-level references after the referenced tables leave Sales.
    FOR fk IN
        SELECT conrelid::regclass AS table_ref, conname
        FROM pg_constraint
        WHERE contype = 'f'
          AND ((conrelid = to_regclass('app.customerorder') AND confrelid IN (to_regclass('app.employee'), to_regclass('app.role')))
            OR (conrelid = to_regclass('app.orderitem') AND confrelid = to_regclass('app.product')))
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.table_ref, fk.conname);
    END LOOP;
END
$guard$;

DROP TABLE IF EXISTS app.supplyorderproduct;
DROP TABLE IF EXISTS app.supplyorder;
DROP TABLE IF EXISTS app.location;
DROP TABLE IF EXISTS app.supplier;
DROP TABLE IF EXISTS app.useraccount;
DROP TABLE IF EXISTS app.rolepermissionlink;
DROP TABLE IF EXISTS app.employee;
DROP TABLE IF EXISTS app.role;

INSERT INTO app.schemamigrations(version) VALUES ('V20261217_02__retire_empty_nonowned_tables') ON CONFLICT DO NOTHING;
COMMIT;
