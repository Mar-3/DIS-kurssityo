CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE app.role (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE app.employee (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    firstname VARCHAR(100) NOT NULL,
    lastname VARCHAR(100),
    roleid BIGINT NOT NULL REFERENCES app.role(id),
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE app.useraccount (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    employeeid BIGINT UNIQUE REFERENCES app.employee(id),
    username VARCHAR(100) NOT NULL UNIQUE,
    email VARCHAR(100) NOT NULL UNIQUE,
    passwordhash VARCHAR(255) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'locked')),
    createdat TIMESTAMPTZ NOT NULL DEFAULT now(),
    updatedat TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE app.rolepermissionlink (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    roleid BIGINT NOT NULL REFERENCES app.role(id),
    permissionid BIGINT NOT NULL,
    level INT NOT NULL CHECK (level BETWEEN 0 AND 3),
    UNIQUE (roleid, permissionid)
);

CREATE TABLE app.auditrecord (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    eventid UUID NOT NULL UNIQUE,
    actoremployeeid BIGINT REFERENCES app.employee(id),
    action VARCHAR(120) NOT NULL,
    resourcetype VARCHAR(80) NOT NULL,
    resourceid VARCHAR(200) NOT NULL,
    occurredat TIMESTAMPTZ NOT NULL,
    requestid VARCHAR(200),
    outcome VARCHAR(30) NOT NULL,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX auditrecord_occurredat_idx ON app.auditrecord (occurredat DESC);
CREATE INDEX auditrecord_actor_occurredat_idx ON app.auditrecord (actoremployeeid, occurredat DESC);

-- Sign-in sessions. Expired rows are removed at the next sign-in.
CREATE TABLE app.session (
    sessionkey VARCHAR(64) PRIMARY KEY,
    userid VARCHAR(80) NOT NULL,
    createdat TIMESTAMPTZ NOT NULL,
    expiresat TIMESTAMPTZ NOT NULL
);
CREATE INDEX session_expiresat_idx ON app.session (expiresat);
COMMENT ON COLUMN app.session.sessionkey IS 'HMAC of the cookie token. The token itself is never stored.';
