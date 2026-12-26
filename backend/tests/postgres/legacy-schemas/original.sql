-- The first schema (commit 2b1dd8e, 2026-12-14): every database held every table.
CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE app.useraccount (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username VARCHAR(100) NOT NULL UNIQUE,
    email VARCHAR(100) NOT NULL UNIQUE,
    passwordhash VARCHAR(255) NOT NULL
);

CREATE TABLE app.role (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE app.rolePermissionLink (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    roleid BIGINT NOT NULL REFERENCES app.role(id),
    permissionid BIGINT NOT NULL,
    level INT NOT NULL CHECK (level BETWEEN 0 AND 3)
    -- 0 = none, 1 = read, 2 = write, 3 = both
);

CREATE TABLE app.employee (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    firstname VARCHAR(100) NOT NULL,
    lastname VARCHAR(100),
    roleid BIGINT NOT NULL REFERENCES app.role(id)
);

CREATE TABLE app.customer (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL
);

CREATE TABLE app.customerorder (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    firstname VARCHAR(100) NOT NULL,
    lastname VARCHAR(100),
    customerid BIGINT NOT NULL REFERENCES app.customer(id),
    handleremployeeid BIGINT NOT NULL REFERENCES app.employee(id),
    roleid BIGINT NOT NULL REFERENCES app.role(id)
);

CREATE TABLE app.product (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(255)
);

CREATE TABLE app.orderitem (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    orderid BIGINT NOT NULL REFERENCES app.customerorder(id),
    productid BIGINT NOT NULL REFERENCES app.product(id)
);

CREATE TABLE app.location (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    productid BIGINT NOT NULL REFERENCES app.product(id),
    quantity BIGINT NOT NULL
);

CREATE TABLE app.supplier (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL
);

CREATE TABLE app.supplyorder (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplierid BIGINT NOT NULL REFERENCES app.supplier(id)
);

CREATE TABLE app.supplyorderProduct (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    productid BIGINT NOT NULL REFERENCES app.product(id),
    supplyorderid BIGINT NOT NULL REFERENCES app.supplyorder(id)
);

INSERT INTO app.useraccount (username, email, passwordhash)
VALUES
(
	'admin',
	'admin@beancounter.com',
	'AAAAAAXXXX'
),
(
	'worker',
	'worker@beancounter.com',
	'AAAAAAXXXXyyy'
);
