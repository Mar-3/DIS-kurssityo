-- Sales runtime storage used by the PostgreSQL adapters.
-- Safe to apply to a new schema. On a legacy schema, refuses to replace the old
-- numeric-ID tables when they contain records; reconcile/back up those records first.
BEGIN;
CREATE SCHEMA IF NOT EXISTS app;

DO $$
BEGIN
  IF to_regclass('app.customerorder') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'customerorder' AND column_name = 'cartid'
     ) THEN
    IF EXISTS (SELECT 1 FROM app.customerorder LIMIT 1)
       OR EXISTS (SELECT 1 FROM app.orderitem LIMIT 1)
       OR EXISTS (SELECT 1 FROM app.payment LIMIT 1)
       OR EXISTS (SELECT 1 FROM app.receipt LIMIT 1)
       OR EXISTS (SELECT 1 FROM app.salesoutbox LIMIT 1) THEN
      RAISE EXCEPTION 'Sales runtime migration stopped: legacy order/payment/receipt data exists; back up and reconcile it before migration.';
    END IF;
    DROP TABLE app.salesoutbox;
    DROP TABLE app.receipt;
    DROP TABLE app.payment;
    DROP TABLE app.orderitem;
    DROP TABLE app.customerorder;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS app.customerorder (
    id UUID PRIMARY KEY,
    cartid UUID NOT NULL,
    customerid VARCHAR(200) NOT NULL,
    employeeid VARCHAR(80) NOT NULL,
    roleid BIGINT,
    status VARCHAR(24) NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'paid', 'completed', 'cancelled', 'refund_pending', 'refunded')),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    subtotalminor BIGINT NOT NULL CHECK (subtotalminor >= 0),
    totalminor BIGINT NOT NULL CHECK (totalminor >= 0),
    idempotencykey VARCHAR(200) NOT NULL,
    requestfingerprint TEXT NOT NULL,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    paidat TIMESTAMPTZ,
    completedat TIMESTAMPTZ,
    UNIQUE (employeeid, idempotencykey)
);

CREATE TABLE IF NOT EXISTS app.orderitem (
    id UUID PRIMARY KEY,
    orderid UUID NOT NULL REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    productid BIGINT NOT NULL,
    productean VARCHAR(14) NOT NULL,
    productname VARCHAR(200) NOT NULL,
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    unitpriceminor BIGINT NOT NULL CHECK (unitpriceminor >= 0),
    linetotalminor BIGINT NOT NULL CHECK (linetotalminor >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE IF NOT EXISTS app.payment (
    id UUID PRIMARY KEY,
    orderid UUID NOT NULL REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    method VARCHAR(16) NOT NULL CHECK (method IN ('cash', 'card')),
    status VARCHAR(20) NOT NULL CHECK (status IN ('pending', 'processing', 'succeeded', 'failed', 'cancelled', 'refunded')),
    amountminor BIGINT NOT NULL CHECK (amountminor >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    providerreference VARCHAR(200),
    providereventid VARCHAR(200) UNIQUE,
    amountreceivedminor BIGINT,
    changeminor BIGINT,
    idempotencyscope VARCHAR(200) NOT NULL,
    idempotencykey VARCHAR(200) NOT NULL,
    requestfingerprint TEXT NOT NULL,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (idempotencyscope, idempotencykey)
);

CREATE TABLE IF NOT EXISTS app.receipt (
    id UUID PRIMARY KEY,
    orderid UUID NOT NULL UNIQUE REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    paymentid UUID NOT NULL REFERENCES app.payment(id) ON DELETE RESTRICT,
    receiptnumber VARCHAR(80) NOT NULL UNIQUE,
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    totalminor BIGINT NOT NULL CHECK (totalminor >= 0),
    issuedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    snapshot JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS app.salesoutbox (
    eventid VARCHAR(200) PRIMARY KEY,
    orderid UUID NOT NULL REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    eventtype VARCHAR(100) NOT NULL,
    schemaversion INT NOT NULL CHECK (schemaversion > 0),
    payload JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_flight', 'delivered', 'dead_letter')),
    attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    availableat TIMESTAMPTZ NOT NULL DEFAULT now(),
    leaseuntil TIMESTAMPTZ,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    deliveredat TIMESTAMPTZ,
    lasterrorcode VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS salesoutbox_pending_idx ON app.salesoutbox (availableat, createdat) WHERE status IN ('pending', 'in_flight');

COMMENT ON COLUMN app.customerorder.employeeid IS 'Employees-owned ID; validated from trusted auth context, no cross-database FK.';
COMMENT ON COLUMN app.orderitem.productid IS 'Inventory-owned product ID; immutable item snapshots remain readable if the catalog changes.';
COMMIT;
