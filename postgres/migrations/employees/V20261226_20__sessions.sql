-- Stores sign-in sessions, so they survive an API restart. Apply after V20261217_01. Additive: no existing rows change.
BEGIN;
CREATE TABLE IF NOT EXISTS app.schemamigrations (
    version VARCHAR(160) PRIMARY KEY,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app.session (
    sessionkey VARCHAR(64) PRIMARY KEY,
    userid VARCHAR(80) NOT NULL,
    createdat TIMESTAMPTZ NOT NULL,
    expiresat TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiresat_idx ON app.session (expiresat);
COMMENT ON COLUMN app.session.sessionkey IS 'HMAC of the cookie token. The token itself is never stored.';
INSERT INTO app.schemamigrations(version) VALUES ('V20261226_20__sessions') ON CONFLICT DO NOTHING;
COMMIT;
