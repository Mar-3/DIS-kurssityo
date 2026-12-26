-- Database safeguard against paying one order twice. Apply after V20261226_01.
-- Stops if an order already has several successful payments: refund or correct those first.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.payment WHERE status = 'succeeded' GROUP BY orderid HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Some orders have more than one successful payment; reconcile them before this migration.';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS payment_one_success_per_order_uq ON app.payment (orderid) WHERE status = 'succeeded';
INSERT INTO app.schemamigrations(version) VALUES ('V20261226_02__one_successful_payment_per_order') ON CONFLICT DO NOTHING;
COMMIT;
