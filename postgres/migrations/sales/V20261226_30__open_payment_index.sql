-- Finds orders with a card payment in progress, whose stock holds are renewed before each new hold.
-- Apply after V20261226_10. Additive, and only an index: the API also works before it is applied.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_open_idx ON app.payment (orderid) WHERE status IN ('pending', 'processing');

INSERT INTO app.schemamigrations(version) VALUES ('V20261226_30__open_payment_index') ON CONFLICT DO NOTHING;
COMMIT;
