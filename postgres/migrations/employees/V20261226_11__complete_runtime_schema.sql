-- Brings databases created before the current postgres/init/employees schema up to it.
-- Apply after V20261217_01. Keeps every row and ID.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Without these rows no employee can be created and the API does not start in demo mode.
INSERT INTO app.role (name)
VALUES ('database_administrator'), ('customer_support'), ('sales_manager'), ('warehouse_employee'), ('cashier')
ON CONFLICT (name) DO NOTHING;

DO $$
DECLARE wanted RECORD;
BEGIN
  FOR wanted IN SELECT * FROM (VALUES
    ('employee', 'employee_status_check', 'CHECK (status IN (''active'', ''inactive''))'),
    ('useraccount', 'useraccount_status_check', 'CHECK (status IN (''active'', ''disabled'', ''locked''))'),
    ('useraccount', 'useraccount_employeeid_key', 'UNIQUE (employeeid)'),
    ('rolepermissionlink', 'rolepermissionlink_roleid_permissionid_key', 'UNIQUE (roleid, permissionid)')
  ) AS c(tablename, name, definition) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('app.%I', wanted.tablename)::regclass AND conname = wanted.name) THEN
      EXECUTE format('ALTER TABLE app.%I ADD CONSTRAINT %I %s', wanted.tablename, wanted.name, wanted.definition);
    END IF;
  END LOOP;
END $$;
-- Replaced by useraccount_employeeid_key.
DROP INDEX IF EXISTS app.useraccount_employeeid_uq;
ALTER TABLE app.useraccount VALIDATE CONSTRAINT useraccount_employeeid_fkey;

CREATE INDEX IF NOT EXISTS auditrecord_occurredat_idx ON app.auditrecord (occurredat DESC);
CREATE INDEX IF NOT EXISTS auditrecord_actor_occurredat_idx ON app.auditrecord (actoremployeeid, occurredat DESC);

INSERT INTO app.schemamigrations(version) VALUES ('V20261226_11__complete_runtime_schema') ON CONFLICT DO NOTHING;
COMMIT;
