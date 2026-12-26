-- Database safeguard against creating two orders from one cart. Apply after V20261226_01.
-- Stops if a cart already has several orders: cancel or correct the duplicates first.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.customerorder GROUP BY cartid HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Some carts have more than one order; reconcile them before this migration.';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS customerorder_one_per_cart_uq ON app.customerorder (cartid);
INSERT INTO app.schemamigrations(version) VALUES ('V20261226_03__one_order_per_cart') ON CONFLICT DO NOTHING;
COMMIT;
