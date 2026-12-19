#!/usr/bin/env bash
# Entrypoint for a hot standby. Runs as the postgres user.
#
# On an empty volume it clones the primary with pg_basebackup through the primary's
# physical replication slot, writes standby.signal and primary_conninfo, then starts
# PostgreSQL as a read-only hot standby. On later starts the existing data directory
# is reused and the standby resumes streaming from where it stopped.
set -Eeuo pipefail

: "${PRIMARY_HOST:?PRIMARY_HOST must be set}"
: "${STREAMING_REPLICATION_USER:?STREAMING_REPLICATION_USER must be set}"
: "${STREAMING_REPLICATION_PASSWORD:?STREAMING_REPLICATION_PASSWORD must be set}"
: "${STREAMING_REPLICATION_SLOT:?STREAMING_REPLICATION_SLOT must be set}"
: "${STANDBY_NAME:?STANDBY_NAME must be set}"
: "${PGDATA:?PGDATA must be set}"
PRIMARY_PORT="${PRIMARY_PORT:-5432}"

# Quote a libpq conninfo value, then an SQL string literal around the whole conninfo.
conninfo_value() { local v=${1//\\/\\\\}; printf "'%s'" "${v//\'/\\\'}"; }
sql_literal() { printf "'%s'" "${1//\'/\'\'}"; }

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  partial="${PGDATA}.partial"
  mkdir -p "$(dirname "$PGDATA")"
  echo "standby ${STANDBY_NAME}: cloning ${PRIMARY_HOST}:${PRIMARY_PORT} via slot ${STREAMING_REPLICATION_SLOT}"
  # The primary may still be running its init scripts (socket only) or restarting: retry.
  until
    rm -rf "$partial"
    PGPASSWORD="$STREAMING_REPLICATION_PASSWORD" pg_basebackup \
      --host="$PRIMARY_HOST" --port="$PRIMARY_PORT" --username="$STREAMING_REPLICATION_USER" \
      --pgdata="$partial" --wal-method=stream --slot="$STREAMING_REPLICATION_SLOT" \
      --checkpoint=fast --no-password
  do
    echo "standby ${STANDBY_NAME}: primary not ready, retrying in 3s"
    sleep 3
  done

  conninfo="host=$(conninfo_value "$PRIMARY_HOST") port=${PRIMARY_PORT}"
  conninfo+=" user=$(conninfo_value "$STREAMING_REPLICATION_USER")"
  conninfo+=" password=$(conninfo_value "$STREAMING_REPLICATION_PASSWORD")"
  conninfo+=" application_name=$(conninfo_value "$STANDBY_NAME")"
  {
    echo "# Written by start-standby.sh"
    echo "primary_conninfo = $(sql_literal "$conninfo")"
    echo "primary_slot_name = $(sql_literal "$STREAMING_REPLICATION_SLOT")"
  } >> "$partial/postgresql.auto.conf"
  touch "$partial/standby.signal"
  chmod 0700 "$partial"
  mv "$partial" "$PGDATA"
  echo "standby ${STANDBY_NAME}: base backup complete"
fi

exec postgres -c hot_standby=on "$@"
