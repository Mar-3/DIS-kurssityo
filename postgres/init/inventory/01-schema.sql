CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE app.product (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    description VARCHAR(1000),
    ean VARCHAR(14) NOT NULL UNIQUE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    buyinpriceminor BIGINT NOT NULL CHECK (buyinpriceminor >= 0),
    salepriceminor BIGINT NOT NULL CHECK (salepriceminor >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    pricingupdatedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    stockquantity BIGINT NOT NULL DEFAULT 0 CHECK (stockquantity >= 0),
    reorderlevel BIGINT CHECK (reorderlevel >= 0),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Shelf or storage location. A product can be stored in several locations.
CREATE TABLE app.location (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code VARCHAR(80) NOT NULL,
    name VARCHAR(200) NOT NULL,
    description VARCHAR(1000),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX location_code_uq ON app.location (lower(code));

CREATE TABLE app.productlocation (
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    locationid BIGINT NOT NULL REFERENCES app.location(id) ON DELETE RESTRICT,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (productid, locationid)
);
CREATE INDEX productlocation_location_idx ON app.productlocation (locationid);

CREATE TABLE app.supplier (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    externalreference VARCHAR(120) UNIQUE,
    contact VARCHAR(200),
    email VARCHAR(254),
    phone VARCHAR(80),
    address VARCHAR(1000),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE app.productsupplier (
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    supplierid BIGINT NOT NULL REFERENCES app.supplier(id) ON DELETE RESTRICT,
    supplierproductcode VARCHAR(120),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (productid, supplierid)
);
CREATE INDEX productsupplier_supplier_idx ON app.productsupplier (supplierid);

CREATE TABLE app.supplyorder (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplierid BIGINT NOT NULL REFERENCES app.supplier(id) ON DELETE RESTRICT,
    status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'partially_received', 'received', 'cancelled')),
    createdbyemployeeid BIGINT,
    expectedat TIMESTAMPTZ,
    submittedat TIMESTAMPTZ,
    receivedat TIMESTAMPTZ,
    cancelledat TIMESTAMPTZ,
    note VARCHAR(1000),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE app.supplyorderproduct (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    supplyorderid BIGINT NOT NULL REFERENCES app.supplyorder(id) ON DELETE RESTRICT,
    orderedquantity BIGINT NOT NULL CHECK (orderedquantity > 0),
    receivedquantity BIGINT NOT NULL DEFAULT 0 CHECK (receivedquantity >= 0 AND receivedquantity <= orderedquantity),
    unitbuyinpriceminorsnapshot BIGINT NOT NULL CHECK (unitbuyinpriceminorsnapshot >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    productnamesnapshot VARCHAR(200) NOT NULL,
    UNIQUE (supplyorderid, productid)
);

CREATE TABLE app.deliveryreceipt (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplierid BIGINT REFERENCES app.supplier(id) ON DELETE RESTRICT,
    supplyorderid BIGINT REFERENCES app.supplyorder(id) ON DELETE RESTRICT,
    supplierdeliveryreference VARCHAR(200),
    idempotencykey VARCHAR(200) NOT NULL UNIQUE,
    payloadfingerprint CHAR(64) NOT NULL,
    receivedbyemployeeid BIGINT NOT NULL,
    receivedat TIMESTAMPTZ NOT NULL,
    note VARCHAR(1000),
    CHECK (supplierid IS NOT NULL OR supplyorderid IS NOT NULL)
);
CREATE UNIQUE INDEX deliveryreceipt_supplier_reference_uq
    ON app.deliveryreceipt (supplierid, supplierdeliveryreference) WHERE supplierdeliveryreference IS NOT NULL;

CREATE TABLE app.deliveryreceiptitem (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    receiptid BIGINT NOT NULL REFERENCES app.deliveryreceipt(id) ON DELETE RESTRICT,
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    supplyorderproductid BIGINT REFERENCES app.supplyorderproduct(id) ON DELETE RESTRICT,
    eansnapshot VARCHAR(14) NOT NULL,
    productnamesnapshot VARCHAR(200) NOT NULL,
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    buyinpriceminorsnapshot BIGINT NOT NULL CHECK (buyinpriceminorsnapshot >= 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE app.stockmovement (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    locationid BIGINT REFERENCES app.location(id) ON DELETE RESTRICT,
    delta BIGINT NOT NULL CHECK (delta <> 0),
    quantityafter BIGINT NOT NULL CHECK (quantityafter >= 0),
    reason VARCHAR(24) NOT NULL CHECK (reason IN ('delivery_receipt', 'sale', 'manual_adjustment', 'correction')),
    referenceid VARCHAR(200) NOT NULL,
    eventid VARCHAR(200),
    -- Set for manual adjustments and corrections so a retried request is applied once.
    idempotencykey VARCHAR(200) UNIQUE,
    note VARCHAR(1000),
    actoremployeeid BIGINT,
    occurredat TIMESTAMPTZ NOT NULL
);
CREATE INDEX stockmovement_product_idx ON app.stockmovement (productid, id);
CREATE UNIQUE INDEX stockmovement_event_product_uq ON app.stockmovement (eventid, productid) WHERE eventid IS NOT NULL;

CREATE TABLE app.processedsaleevent (
    eventid VARCHAR(200) PRIMARY KEY,
    saleid VARCHAR(200) NOT NULL,
    payloadfingerprint CHAR(64) NOT NULL,
    appliedat TIMESTAMPTZ NOT NULL DEFAULT now(),
    result JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- Stock held for unpaid Sales orders. stockquantity stays the physical count; expired rows no longer count.
CREATE TABLE app.stockreservation (
    saleid VARCHAR(200) NOT NULL,
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    expiresat TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (saleid, productid)
);
CREATE INDEX stockreservation_product_idx ON app.stockreservation (productid, expiresat);
CREATE INDEX processedsaleevent_sale_idx ON app.processedsaleevent (saleid);

CREATE TABLE app.catalogoutbox (
    eventid UUID PRIMARY KEY,
    productid BIGINT NOT NULL REFERENCES app.product(id) ON DELETE RESTRICT,
    productversion BIGINT NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_flight', 'published', 'dead_letter')),
    attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    availableat TIMESTAMPTZ NOT NULL DEFAULT now(),
    leaseuntil TIMESTAMPTZ,
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    deliveredat TIMESTAMPTZ,
    lasterrorcode VARCHAR(100)
);
CREATE INDEX catalogoutbox_pending_idx ON app.catalogoutbox (availableat, createdat) WHERE status IN ('pending', 'in_flight');

-- Replication intentionally excludes stock, supplier and buy-in data.
\getenv catalog_user INVENTORY_CATALOG_REPLICATION_USER
\getenv catalog_password INVENTORY_CATALOG_REPLICATION_PASSWORD
SELECT format('CREATE ROLE %I LOGIN REPLICATION PASSWORD %L', :'catalog_user', :'catalog_password')\gexec
SELECT format('GRANT USAGE ON SCHEMA app TO %I', :'catalog_user')\gexec
SELECT format('GRANT SELECT (id, name, ean, active, salepriceminor, currency, version, updatedat) ON app.product TO %I', :'catalog_user')\gexec
CREATE PUBLICATION inventory_sales_catalog_pub FOR TABLE app.product (id, name, ean, active, salepriceminor, currency, version, updatedat);
