CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE app.customer (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    email VARCHAR(254),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE app.customerorder (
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
    customerrecordid BIGINT REFERENCES app.customer(id) ON DELETE RESTRICT,
    UNIQUE (employeeid, idempotencykey)
);
-- A cart becomes at most one order.
CREATE UNIQUE INDEX customerorder_one_per_cart_uq ON app.customerorder (cartid);
CREATE INDEX customerorder_customer_idx ON app.customerorder (customerrecordid) WHERE customerrecordid IS NOT NULL;
CREATE INDEX customerorder_unpaid_idx ON app.customerorder (createdat) WHERE status = 'pending_payment';
COMMENT ON COLUMN app.customerorder.customerid IS 'Customer reference as entered at checkout, for example walk-in.';
COMMENT ON COLUMN app.customerorder.customerrecordid IS 'Set when the entered reference is a known customer number; null for walk-ins.';
COMMENT ON COLUMN app.customerorder.employeeid IS 'Employees-owned ID; validated from trusted auth context, no cross-database FK.';
COMMENT ON COLUMN app.customerorder.roleid IS 'Optional historical role ID snapshot; never used for authorization.';

-- Checkout carts. Expired rows are removed a day later, when a new cart is created.
CREATE TABLE app.cart (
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
CREATE INDEX cart_expiresat_idx ON app.cart (expiresat);

CREATE TABLE app.orderitem (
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
CREATE INDEX orderitem_order_idx ON app.orderitem (orderid);
COMMENT ON COLUMN app.orderitem.productid IS 'Inventory-owned product ID; immutable item snapshots remain readable if the catalog changes.';

CREATE TABLE app.payment (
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

CREATE INDEX payment_order_idx ON app.payment (orderid);
-- Payments still in progress: their orders keep their stock.
CREATE INDEX payment_open_idx ON app.payment (orderid) WHERE status IN ('pending', 'processing');
-- An order can be paid only once.
CREATE UNIQUE INDEX payment_one_success_per_order_uq ON app.payment (orderid) WHERE status = 'succeeded';

CREATE TABLE app.receipt (
    id UUID PRIMARY KEY,
    orderid UUID NOT NULL UNIQUE REFERENCES app.customerorder(id) ON DELETE RESTRICT,
    paymentid UUID NOT NULL REFERENCES app.payment(id) ON DELETE RESTRICT,
    receiptnumber VARCHAR(80) NOT NULL UNIQUE,
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    totalminor BIGINT NOT NULL CHECK (totalminor >= 0),
    issuedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    snapshot JSONB NOT NULL
);

CREATE TABLE app.salesoutbox (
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

-- postgres/roles/sales.sql later turns this into the API's login and sets its final privileges.
SELECT 'CREATE ROLE sales_application NOLOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sales_application')\gexec
GRANT USAGE ON SCHEMA app TO sales_application;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.customer, app.customerorder, app.orderitem, app.payment, app.receipt, app.salesoutbox TO sales_application;
GRANT SELECT ON app.product TO sales_application;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO sales_application;
