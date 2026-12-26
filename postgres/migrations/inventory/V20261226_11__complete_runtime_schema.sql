-- Brings databases created before the current postgres/init/inventory schema up to it: the columns,
-- types, tables and constraints that V20261217_01 does not add and the API needs.
-- Apply after V20261226_10. Keeps every row and ID. Stops if products or supply order lines still
-- lack values that only the owner can supply; fill them in and run it again.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.product WHERE ean IS NULL OR buyinpriceminor IS NULL OR salepriceminor IS NULL OR currency IS NULL) THEN
    RAISE EXCEPTION 'Migration stopped: some products have no EAN, buy-in price, sale price or currency; fill them in before migration.';
  END IF;
  IF EXISTS (SELECT 1 FROM app.supplyorderproduct
             WHERE orderedquantity IS NULL OR unitbuyinpriceminorsnapshot IS NULL OR currency IS NULL OR productnamesnapshot IS NULL) THEN
    RAISE EXCEPTION 'Migration stopped: some supply order lines have no quantity, price, currency or product name; fill them in before migration.';
  END IF;
END $$;

-- PostgreSQL refuses to change a published column's type, so the table leaves the catalog publication
-- meanwhile. Subscribers never see that: both changes commit together.
DO $$
BEGIN
  IF (SELECT character_maximum_length FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'product' AND column_name = 'name') < 200 THEN
    ALTER PUBLICATION inventory_sales_catalog_pub DROP TABLE app.product;
    ALTER TABLE app.product ALTER COLUMN name TYPE VARCHAR(200);
    ALTER PUBLICATION inventory_sales_catalog_pub ADD TABLE app.product (id, name, ean, active, salepriceminor, currency, version, updatedat);
  END IF;
END $$;
ALTER TABLE app.product ADD COLUMN IF NOT EXISTS description VARCHAR(1000);
ALTER TABLE app.product ALTER COLUMN description TYPE VARCHAR(1000);
ALTER TABLE app.product ALTER COLUMN ean SET NOT NULL;
ALTER TABLE app.product ALTER COLUMN buyinpriceminor SET NOT NULL;
ALTER TABLE app.product ALTER COLUMN salepriceminor SET NOT NULL;
ALTER TABLE app.product ALTER COLUMN currency SET NOT NULL;
ALTER TABLE app.product ADD COLUMN IF NOT EXISTS pricingupdatedat TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE app.product ADD COLUMN IF NOT EXISTS reorderlevel BIGINT;

ALTER TABLE app.location ALTER COLUMN name TYPE VARCHAR(200);
ALTER TABLE app.location ADD COLUMN IF NOT EXISTS description VARCHAR(1000);
ALTER TABLE app.location ADD COLUMN IF NOT EXISTS createdat TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE app.location ADD COLUMN IF NOT EXISTS updatedat TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE app.location SET code = 'LOC-' || id WHERE code IS NULL;
ALTER TABLE app.location ALTER COLUMN code SET NOT NULL;

-- A location row used to hold one product and its quantity. The quantity moves to the product and the
-- link to app.productlocation, each only when its new home is created, so a later run changes nothing.
DO $$
DECLARE
  one_product_per_location BOOLEAN := EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'location' AND column_name = 'productid');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'product' AND column_name = 'stockquantity') THEN
    ALTER TABLE app.product ADD COLUMN stockquantity BIGINT NOT NULL DEFAULT 0;
    IF one_product_per_location THEN
      UPDATE app.product p SET stockquantity = l.quantity
        FROM (SELECT productid, sum(quantity) AS quantity FROM app.location GROUP BY productid) l
       WHERE l.productid = p.id;
    END IF;
  END IF;
  IF to_regclass('app.productlocation') IS NULL THEN
    CREATE TABLE app.productlocation (
        productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
        locationid BIGINT NOT NULL REFERENCES app.location(id) ON DELETE RESTRICT,
        createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (productid, locationid)
    );
    IF one_product_per_location THEN
      INSERT INTO app.productlocation (productid, locationid) SELECT productid, id FROM app.location;
    END IF;
  END IF;
  -- The old columns stay as a record, but new locations no longer fill them.
  IF one_product_per_location THEN
    ALTER TABLE app.location ALTER COLUMN productid DROP NOT NULL;
    ALTER TABLE app.location ALTER COLUMN quantity DROP NOT NULL;
    ALTER TABLE app.location ALTER COLUMN quantity DROP DEFAULT;
  END IF;
  -- The same code used to be allowed once per product.
  IF EXISTS (SELECT 1 FROM app.location GROUP BY lower(code) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Migration stopped: several locations share a code; give each location its own code before migration.';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS location_code_uq ON app.location (lower(code));
CREATE INDEX IF NOT EXISTS productlocation_location_idx ON app.productlocation (locationid);

ALTER TABLE app.supplier ALTER COLUMN name TYPE VARCHAR(200);
ALTER TABLE app.supplier ADD COLUMN IF NOT EXISTS createdat TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE app.supplier ADD COLUMN IF NOT EXISTS updatedat TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS app.productsupplier (
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    supplierid BIGINT NOT NULL REFERENCES app.supplier(id) ON DELETE RESTRICT,
    supplierproductcode VARCHAR(120),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (productid, supplierid)
);
CREATE INDEX IF NOT EXISTS productsupplier_supplier_idx ON app.productsupplier (supplierid);

ALTER TABLE app.supplyorder ADD COLUMN IF NOT EXISTS expectedat TIMESTAMPTZ;
ALTER TABLE app.supplyorder ADD COLUMN IF NOT EXISTS submittedat TIMESTAMPTZ;
ALTER TABLE app.supplyorder ADD COLUMN IF NOT EXISTS receivedat TIMESTAMPTZ;
ALTER TABLE app.supplyorder ADD COLUMN IF NOT EXISTS cancelledat TIMESTAMPTZ;
ALTER TABLE app.supplyorder ADD COLUMN IF NOT EXISTS note VARCHAR(1000);
ALTER TABLE app.supplyorder ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE app.supplyorderproduct ALTER COLUMN orderedquantity SET NOT NULL;
ALTER TABLE app.supplyorderproduct ALTER COLUMN unitbuyinpriceminorsnapshot SET NOT NULL;
ALTER TABLE app.supplyorderproduct ALTER COLUMN currency SET NOT NULL;
ALTER TABLE app.supplyorderproduct ALTER COLUMN productnamesnapshot SET NOT NULL;

ALTER TABLE app.stockmovement ADD COLUMN IF NOT EXISTS idempotencykey VARCHAR(200);
ALTER TABLE app.stockmovement ADD COLUMN IF NOT EXISTS note VARCHAR(1000);
CREATE INDEX IF NOT EXISTS stockmovement_product_idx ON app.stockmovement (productid, id);
-- Sales uses text event IDs and UUID order IDs. With the old types every completed sale was refused.
ALTER TABLE app.stockmovement ALTER COLUMN eventid TYPE VARCHAR(200) USING eventid::text;
ALTER TABLE app.processedsaleevent ALTER COLUMN eventid TYPE VARCHAR(200) USING eventid::text;
ALTER TABLE app.processedsaleevent ALTER COLUMN saleid TYPE VARCHAR(200) USING saleid::text;

-- The API recognises unique constraints by the names a fresh install gives them.
DO $$
DECLARE wanted RECORD;
BEGIN
  FOR wanted IN SELECT * FROM (VALUES
    ('product', 'product_ean_key', 'UNIQUE (ean)'),
    ('product', 'product_buyinpriceminor_check', 'CHECK (buyinpriceminor >= 0)'),
    ('product', 'product_salepriceminor_check', 'CHECK (salepriceminor >= 0)'),
    ('product', 'product_currency_check', 'CHECK (currency ~ ''^[A-Z]{3}$'')'),
    ('product', 'product_stockquantity_check', 'CHECK (stockquantity >= 0)'),
    ('product', 'product_reorderlevel_check', 'CHECK (reorderlevel >= 0)'),
    ('product', 'product_version_check', 'CHECK (version > 0)'),
    ('supplier', 'supplier_externalreference_key', 'UNIQUE (externalreference)'),
    ('supplyorder', 'supplyorder_status_check', 'CHECK (status IN (''draft'', ''submitted'', ''partially_received'', ''received'', ''cancelled''))'),
    ('supplyorder', 'supplyorder_version_check', 'CHECK (version > 0)'),
    ('supplyorderproduct', 'supplyorderproduct_check', 'CHECK (receivedquantity >= 0 AND receivedquantity <= orderedquantity)'),
    ('supplyorderproduct', 'supplyorderproduct_orderedquantity_check', 'CHECK (orderedquantity > 0)'),
    ('supplyorderproduct', 'supplyorderproduct_unitbuyinpriceminorsnapshot_check', 'CHECK (unitbuyinpriceminorsnapshot >= 0)'),
    ('supplyorderproduct', 'supplyorderproduct_currency_check', 'CHECK (currency ~ ''^[A-Z]{3}$'')'),
    ('supplyorderproduct', 'supplyorderproduct_supplyorderid_productid_key', 'UNIQUE (supplyorderid, productid)'),
    ('deliveryreceiptitem', 'deliveryreceiptitem_currency_check', 'CHECK (currency ~ ''^[A-Z]{3}$'')'),
    ('stockmovement', 'stockmovement_reason_check', 'CHECK (reason IN (''delivery_receipt'', ''sale'', ''manual_adjustment'', ''correction''))'),
    ('stockmovement', 'stockmovement_idempotencykey_key', 'UNIQUE (idempotencykey)'),
    ('catalogoutbox', 'catalogoutbox_status_check', 'CHECK (status IN (''pending'', ''in_flight'', ''published'', ''dead_letter''))'),
    ('catalogoutbox', 'catalogoutbox_attempts_check', 'CHECK (attempts >= 0)')
  ) AS c(tablename, name, definition) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('app.%I', wanted.tablename)::regclass AND conname = wanted.name) THEN
      EXECUTE format('ALTER TABLE app.%I ADD CONSTRAINT %I %s', wanted.tablename, wanted.name, wanted.definition);
    END IF;
  END LOOP;
END $$;
-- Replaced by product_ean_key.
DROP INDEX IF EXISTS app.product_ean_uq;

INSERT INTO app.schemamigrations(version) VALUES ('V20261226_11__complete_runtime_schema') ON CONFLICT DO NOTHING;
COMMIT;
