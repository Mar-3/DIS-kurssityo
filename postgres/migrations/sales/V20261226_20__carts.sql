-- Stores open checkout carts, so they survive an API restart. Apply after V20261226_03. Additive: no existing rows change.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app.cart (
    id UUID PRIMARY KEY,
    customerid VARCHAR(200),
    status VARCHAR(16) NOT NULL CHECK (status IN ('open', 'checked_out', 'expired')),
    currency CHAR(3) CHECK (currency ~ '^[A-Z]{3}$'),
    totalminor BIGINT NOT NULL CHECK (totalminor >= 0),
    items JSONB NOT NULL,
    createdat TIMESTAMPTZ NOT NULL,
    updatedat TIMESTAMPTZ NOT NULL,
    expiresat TIMESTAMPTZ NOT NULL,
    -- Held by the API instance that is changing the cart. It lapses by itself if that instance stops.
    locktoken UUID,
    lockeduntil TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS cart_expiresat_idx ON app.cart (expiresat);
INSERT INTO app.schemamigrations(version) VALUES ('V20261226_20__carts') ON CONFLICT DO NOTHING;
COMMIT;
