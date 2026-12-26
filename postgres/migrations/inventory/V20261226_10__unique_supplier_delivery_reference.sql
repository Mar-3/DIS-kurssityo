-- One receipt per supplier delivery reference, enforced by the database so that two
-- simultaneous requests cannot both add the same delivery to stock.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM app.deliveryreceipt
    WHERE supplierid IS NOT NULL AND supplierdeliveryreference IS NOT NULL
    GROUP BY supplierid, supplierdeliveryreference HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration stopped: some supplier delivery references have several receipts; check whether those deliveries were booked into stock twice before migration.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS deliveryreceipt_supplier_reference_uq
  ON app.deliveryreceipt (supplierid, supplierdeliveryreference) WHERE supplierdeliveryreference IS NOT NULL;

INSERT INTO app.schemamigrations(version) VALUES ('V20261226_10__unique_supplier_delivery_reference') ON CONFLICT DO NOTHING;
COMMIT;
