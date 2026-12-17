CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE app.customer (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    email VARCHAR(254),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE app.customerorder (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    firstname VARCHAR(100) NOT NULL,
    lastname VARCHAR(100),
    customerid BIGINT NOT NULL REFERENCES app.customer(id) ON DELETE RESTRICT,
    handleremployeeid BIGINT NOT NULL,
    roleid BIGINT,
    status VARCHAR(24) NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'paid', 'completed', 'cancelled', 'refund_pending', 'refunded')),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    subtotalminor BIGINT NOT NULL CHECK (subtotalminor >= 0),
    totalminor BIGINT NOT NULL CHECK (totalminor >= 0),
    idempotencykey VARCHAR(200) NOT NULL,
    requestfingerprint CHAR(64) NOT NULL,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    paidat TIMESTAMPTZ,
    completedat TIMESTAMPTZ,
    UNIQUE (handleremployeeid, idempotencykey)
);
COMMENT ON COLUMN app.customerorder.handleremployeeid IS 'Employees-owned ID; validated from trusted auth context, no cross-database FK.';
COMMENT ON COLUMN app.customerorder.roleid IS 'Optional historical role ID snapshot; never used for authorization.';

CREATE TABLE app.orderitem (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    orderid BIGINT NOT NULL REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    productid BIGINT NOT NULL,
    productean VARCHAR(14) NOT NULL,
    productname VARCHAR(200) NOT NULL,
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    unitpriceminor BIGINT NOT NULL CHECK (unitpriceminor >= 0),
    linetotalminor BIGINT NOT NULL CHECK (linetotalminor >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$')
);
COMMENT ON COLUMN app.orderitem.productid IS 'Inventory-owned product ID; immutable item snapshots remain readable if the catalog changes.';

CREATE TABLE app.payment (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    orderid BIGINT NOT NULL REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    method VARCHAR(16) NOT NULL CHECK (method IN ('cash', 'card')),
    status VARCHAR(20) NOT NULL CHECK (status IN ('pending', 'processing', 'succeeded', 'failed', 'cancelled', 'refunded')),
    amountminor BIGINT NOT NULL CHECK (amountminor >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    providerreference VARCHAR(200),
    providereventid VARCHAR(200) UNIQUE,
    idempotencyscope VARCHAR(200) NOT NULL,
    idempotencykey VARCHAR(200) NOT NULL,
    requestfingerprint CHAR(64) NOT NULL,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (idempotencyscope, idempotencykey)
);

CREATE TABLE app.receipt (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    orderid BIGINT NOT NULL UNIQUE REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    paymentid BIGINT NOT NULL REFERENCES app.payment(id) ON DELETE RESTRICT,
    receiptnumber VARCHAR(80) NOT NULL UNIQUE,
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    totalminor BIGINT NOT NULL CHECK (totalminor >= 0),
    issuedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    snapshot JSONB NOT NULL
);

CREATE TABLE app.salesoutbox (
    eventid UUID PRIMARY KEY,
    orderid BIGINT NOT NULL REFERENCES app.customerorder(id) ON DELETE RESTRICT,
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
CREATE INDEX salesoutbox_pending_idx ON app.salesoutbox (availableat, createdat) WHERE status IN ('pending', 'in_flight');

-- Logical-replication target. Inventory is the only writer; Sales application gets SELECT only.
CREATE TABLE app.product (
    id BIGINT PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    ean VARCHAR(14) NOT NULL UNIQUE,
    active BOOLEAN NOT NULL,
    salepriceminor BIGINT NOT NULL CHECK (salepriceminor >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    version BIGINT NOT NULL CHECK (version > 0),
    updatedat TIMESTAMPTZ NOT NULL
);

CREATE ROLE sales_application NOLOGIN;
GRANT USAGE ON SCHEMA app TO sales_application;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.customer, app.customerorder, app.orderitem, app.payment, app.receipt, app.salesoutbox TO sales_application;
GRANT SELECT ON app.product TO sales_application;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO sales_application;
