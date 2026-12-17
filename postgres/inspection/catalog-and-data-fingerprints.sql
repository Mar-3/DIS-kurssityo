\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;

\echo DATABASE
SELECT current_database() AS database_name, current_setting('server_version') AS postgres_version;

\echo TABLES_AND_COLUMNS
SELECT table_name, ordinal_position, column_name, data_type, is_nullable, coalesce(column_default, '') AS column_default
FROM information_schema.columns
WHERE table_schema = 'app'
ORDER BY table_name, ordinal_position;

\echo CONSTRAINTS
SELECT conrelid::regclass AS table_name, conname, contype, pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint
WHERE connamespace = 'app'::regnamespace
ORDER BY conrelid::regclass::text, conname;

\echo TABLE_ROW_COUNTS_AND_FINGERPRINTS
SELECT format(
    'SELECT %L AS table_name, count(*) AS row_count, coalesce(md5(string_agg(md5(to_jsonb(t)::text), %L ORDER BY md5(to_jsonb(t)::text))), md5(%L)) AS row_fingerprint FROM %I.%I AS t;',
    table_schema || '.' || table_name,
    '',
    '',
    table_schema,
    table_name
)
FROM information_schema.tables
WHERE table_schema = 'app' AND table_type = 'BASE TABLE'
ORDER BY table_name
\gexec

COMMIT;
