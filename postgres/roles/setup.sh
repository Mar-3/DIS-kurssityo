#!/bin/sh
# Creates the API's database logins and sets their privileges. Runs on every `docker compose up`,
# so it also covers volumes created before these roles existed.
set -eu
cd "$(dirname "$0")"

apply() { # module host user password database application-password
  PGPASSWORD="$4" APPLICATION_ROLE_PASSWORD="$6" \
    psql -h "$2" -p "${PGPORT:-5432}" -U "$3" -d "$5" -X -q -v ON_ERROR_STOP=1 -f "$1.sql"
  echo "application role ready: $1"
}

apply employees "${EMPLOYEES_DB_HOST:-employees}" "$EMPLOYEES_DB_USER" "$EMPLOYEES_DB_PASSWORD" "$EMPLOYEES_DB_NAME" "$EMPLOYEES_APP_PASSWORD"
apply inventory "${INVENTORY_DB_HOST:-inventory}" "$INVENTORY_DB_USER" "$INVENTORY_DB_PASSWORD" "$INVENTORY_DB_NAME" "$INVENTORY_APP_PASSWORD"
apply sales "${SALES_DB_HOST:-sales}" "$SALES_DB_USER" "$SALES_DB_PASSWORD" "$SALES_DB_NAME" "$SALES_APP_PASSWORD"
