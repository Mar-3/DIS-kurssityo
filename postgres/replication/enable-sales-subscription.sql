-- Run once after Employees, Inventory and Sales have initialized.
-- Uses the Docker Compose service DNS name, not a host-published port.
\getenv catalog_user INVENTORY_CATALOG_REPLICATION_USER
\getenv catalog_password INVENTORY_CATALOG_REPLICATION_PASSWORD
\getenv inventory_db INVENTORY_DB_NAME
\getenv copy_data INVENTORY_CATALOG_COPY_DATA
\if :{?copy_data}
\else
\set copy_data true
\endif
\if :{?inventory_db}
\else
\set inventory_db db2
\endif

SELECT format(
    'CREATE SUBSCRIPTION sales_product_catalog_sub CONNECTION %L PUBLICATION inventory_sales_catalog_pub WITH (copy_data = %s, create_slot = true, enabled = true)',
    -- A connection string escapes ' and \ with a backslash, unlike an SQL literal.
    (SELECT 'host=inventory port=5432 sslmode=disable ' || string_agg(format('%s=''%s''', key, regexp_replace(value, '([''\\])', '\\\1', 'g')), ' ')
       FROM (VALUES ('dbname', :'inventory_db'), ('user', :'catalog_user'), ('password', :'catalog_password')) AS setting(key, value)),
    CASE WHEN lower(:'copy_data') = 'true' THEN 'true' ELSE 'false' END
)
WHERE NOT EXISTS (
    SELECT 1 FROM pg_subscription WHERE subname = 'sales_product_catalog_sub'
)\gexec

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_subscription WHERE subname = 'sales_product_catalog_sub' AND subenabled) THEN
        RAISE EXCEPTION 'Sales product catalog subscription was not created or is disabled.';
    END IF;
END
$$;

-- "Enabled" only means the copy may start. Wait until the first copy has finished ('r' = ready).
DO $$
DECLARE
    deadline TIMESTAMPTZ := clock_timestamp() + interval '2 minutes';
BEGIN
    LOOP
        EXIT WHEN EXISTS (
            SELECT 1 FROM pg_subscription_rel r JOIN pg_subscription s ON s.oid = r.srsubid
            WHERE s.subname = 'sales_product_catalog_sub'
        ) AND NOT EXISTS (
            SELECT 1 FROM pg_subscription_rel r JOIN pg_subscription s ON s.oid = r.srsubid
            WHERE s.subname = 'sales_product_catalog_sub' AND r.srsubstate <> 'r'
        );
        IF clock_timestamp() > deadline THEN
            RAISE EXCEPTION 'The first copy of the product catalog did not finish within 2 minutes; see the Sales and Inventory database logs.';
        END IF;
        PERFORM pg_sleep(0.5);
    END LOOP;
END
$$;
\echo 'Sales product catalog is copied and replicating.'
