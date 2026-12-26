-- Indexes for order lookups and expiry, and an optional link from orders to customers.
-- Apply after V20261226_01. Additive: existing orders keep their entered customer reference.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app.customer (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    email VARCHAR(254),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE app.customerorder ADD COLUMN IF NOT EXISTS customerrecordid BIGINT REFERENCES app.customer(id) ON DELETE RESTRICT;
UPDATE app.customerorder o SET customerrecordid = c.id
  FROM app.customer c
 WHERE o.customerrecordid IS NULL AND btrim(o.customerid) = c.id::text;

CREATE INDEX IF NOT EXISTS customerorder_customer_idx ON app.customerorder (customerrecordid) WHERE customerrecordid IS NOT NULL;
CREATE INDEX IF NOT EXISTS customerorder_unpaid_idx ON app.customerorder (createdat) WHERE status = 'pending_payment';
CREATE INDEX IF NOT EXISTS orderitem_order_idx ON app.orderitem (orderid);
CREATE INDEX IF NOT EXISTS payment_order_idx ON app.payment (orderid);

COMMENT ON COLUMN app.customerorder.customerid IS 'Customer reference as entered at checkout, for example walk-in.';
COMMENT ON COLUMN app.customerorder.customerrecordid IS 'Set when the entered reference is a known customer number; null for walk-ins.';

INSERT INTO app.schemamigrations(version) VALUES ('V20261226_10__order_indexes_and_customer_link') ON CONFLICT DO NOTHING;
COMMIT;
