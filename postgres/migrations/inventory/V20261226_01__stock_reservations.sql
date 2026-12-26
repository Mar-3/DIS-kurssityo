-- Apply after V20261217_01. Additive: no existing rows change.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Stock held for unpaid Sales orders. stockquantity stays the physical count; expired rows no longer count.
CREATE TABLE IF NOT EXISTS app.stockreservation (
    saleid VARCHAR(200) NOT NULL,
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    expiresat TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (saleid, productid)
);
CREATE INDEX IF NOT EXISTS stockreservation_product_idx ON app.stockreservation (productid, expiresat);
CREATE INDEX IF NOT EXISTS processedsaleevent_sale_idx ON app.processedsaleevent (saleid);
INSERT INTO app.schemamigrations(version) VALUES ('V20261226_01__stock_reservations') ON CONFLICT DO NOTHING;
COMMIT;
