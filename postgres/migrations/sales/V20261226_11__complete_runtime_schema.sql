-- Brings the customer and catalog tables of older databases up to postgres/init/sales.
-- Apply after V20261226_10. Keeps every row and ID. Stops if catalog rows have no EAN or price:
-- Inventory owns the catalog, so correct those rows from Inventory (or remove them) first.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.product WHERE ean IS NULL OR salepriceminor IS NULL OR currency IS NULL) THEN
    RAISE EXCEPTION 'Migration stopped: some Sales catalog rows have no EAN, price or currency; correct them from Inventory before migration.';
  END IF;
END $$;

ALTER TABLE app.customer ALTER COLUMN name TYPE VARCHAR(200);
-- Inventory allows 200 characters; a longer name than this column holds stops the replication.
ALTER TABLE app.product ALTER COLUMN name TYPE VARCHAR(200);
ALTER TABLE app.product ALTER COLUMN id DROP IDENTITY IF EXISTS;
ALTER TABLE app.product ALTER COLUMN ean SET NOT NULL;
ALTER TABLE app.product ALTER COLUMN salepriceminor SET NOT NULL;
ALTER TABLE app.product ALTER COLUMN currency SET NOT NULL;

DO $$
DECLARE wanted RECORD;
BEGIN
  FOR wanted IN SELECT * FROM (VALUES
    ('product_ean_key', 'UNIQUE (ean)'),
    ('product_salepriceminor_check', 'CHECK (salepriceminor >= 0)'),
    ('product_currency_check', 'CHECK (currency ~ ''^[A-Z]{3}$'')'),
    ('product_version_check', 'CHECK (version > 0)')
  ) AS c(name, definition) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'app.product'::regclass AND conname = wanted.name) THEN
      EXECUTE format('ALTER TABLE app.product ADD CONSTRAINT %I %s', wanted.name, wanted.definition);
    END IF;
  END LOOP;
END $$;
-- Replaced by product_ean_key.
DROP INDEX IF EXISTS app.product_ean_uq;

INSERT INTO app.schemamigrations(version) VALUES ('V20261226_11__complete_runtime_schema') ON CONFLICT DO NOTHING;
COMMIT;
