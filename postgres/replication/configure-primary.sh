# Sourced by docker-entrypoint.sh from each primary's /docker-entrypoint-initdb.d
# (see init/*/90-streaming-replication.sh). Runs once, on an empty data volume,
# after the schema and seed scripts.
#
# Prepares the primary for its streaming-replication standby:
#   * a LOGIN REPLICATION role the standby connects as,
#   * a physical replication slot, so the primary keeps WAL the standby still needs,
#   * a pg_hba.conf entry allowing that role to open replication connections,
#   * optionally synchronous_standby_names (Inventory and Sales; Employees stays async).
#
# synchronous_standby_names is written with ALTER SYSTEM and takes effect when the real
# server starts. Setting it on the command line would make the init scripts' own commits
# wait for a standby that cannot exist yet.

: "${STREAMING_REPLICATION_USER:?STREAMING_REPLICATION_USER must be set}"
: "${STREAMING_REPLICATION_PASSWORD:?STREAMING_REPLICATION_PASSWORD must be set}"
: "${STREAMING_REPLICATION_SLOT:?STREAMING_REPLICATION_SLOT must be set}"

psql -v ON_ERROR_STOP=1 --no-psqlrc \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=repl_user="$STREAMING_REPLICATION_USER" \
  --set=repl_password="$STREAMING_REPLICATION_PASSWORD" \
  --set=repl_slot="$STREAMING_REPLICATION_SLOT" \
  --set=sync_names="${SYNCHRONOUS_STANDBY_NAMES:-}" <<'SQL'
SELECT format('CREATE ROLE %I WITH LOGIN REPLICATION PASSWORD %L', :'repl_user', :'repl_password')\gexec
SELECT pg_create_physical_replication_slot(:'repl_slot');
SELECT format('ALTER SYSTEM SET synchronous_standby_names = %L', :'sync_names')
WHERE :'sync_names' <> ''\gexec
SQL

printf '\n# Streaming replication standby\nhost replication %s all scram-sha-256\n' \
  "$STREAMING_REPLICATION_USER" >> "$PGDATA/pg_hba.conf"

echo "streaming replication: role ${STREAMING_REPLICATION_USER}, slot ${STREAMING_REPLICATION_SLOT}, synchronous_standby_names='${SYNCHRONOUS_STANDBY_NAMES:-}'"
