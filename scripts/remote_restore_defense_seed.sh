#!/usr/bin/env bash
set -eu
set -o pipefail

mkdir -p /home/deploy/backups
cd /var/www/corvex

STAMP=$(date +%F-%H%M)

# Read only needed keys from .env (do NOT source — values may contain spaces/special chars)
env_get() {
  local key="$1"
  local raw
  raw=$(grep -E "^${key}=" .env | head -n 1 | cut -d= -f2- || true)
  raw="${raw%$'\r'}"
  if [[ "$raw" == \"*\" && "$raw" == *\" ]]; then
    raw="${raw:1:${#raw}-2}"
  elif [[ "$raw" == \'*\' && "$raw" == *\' ]]; then
    raw="${raw:1:${#raw}-2}"
  fi
  printf '%s' "$raw"
}

DB_USER_VAL=$(env_get DB_USER)
DB_NAME_VAL=$(env_get DB_NAME)
DB_PASSWORD_VAL=$(env_get DB_PASSWORD)
DB_USER_VAL=${DB_USER_VAL:-corvex}
DB_NAME_VAL=${DB_NAME_VAL:-corvex}

if [[ -z "$DB_PASSWORD_VAL" ]]; then
  echo "DB_PASSWORD missing in /var/www/corvex/.env" >&2
  exit 1
fi

export PGPASSWORD="$DB_PASSWORD_VAL"
export PGHOST=127.0.0.1
export PGUSER="$DB_USER_VAL"
export PGDATABASE="$DB_NAME_VAL"

echo "Taking pre-restore backup..."
pg_dump | gzip > "/home/deploy/backups/corvex-pre-defense-restore-${STAMP}.sql.gz"
echo "Pre-restore backup: /home/deploy/backups/corvex-pre-defense-restore-${STAMP}.sql.gz"

echo "Stopping API (best effort)..."
command -v pm2 >/dev/null 2>&1 && pm2 stop all || true

echo "Clearing public schema (no sudo)..."
psql -v ON_ERROR_STOP=1 <<'SQL'
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid();

DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO PUBLIC;
GRANT ALL ON SCHEMA public TO CURRENT_USER;
SQL

echo "Restoring seeded dump..."
# Skip dump lines that require superuser / ownership changes
gunzip -c "/home/deploy/backups/corvex-defense-seeded-for-prod.sql.gz" \
  | grep -v -E '^(ALTER .* OWNER TO |GRANT |REVOKE |\\\\restrict|\\\\unrestrict)' \
  | psql -v ON_ERROR_STOP=1

echo "Verify migrations 111/112:"
psql -c "SELECT migration FROM schema_migrations WHERE migration LIKE '111%' OR migration LIKE '112%';"

echo "Verify protected users:"
psql -c "SELECT email FROM users WHERE email LIKE '%@corvexph.site' ORDER BY 1;"

echo "Verify history window:"
psql -c "SELECT COUNT(*) AS invoices FROM sales_invoices; SELECT MIN(invoices_date), MAX(invoices_date) FROM sales_invoices;"

unset PGPASSWORD

echo "Starting API..."
command -v pm2 >/dev/null 2>&1 && pm2 restart all || true
pm2 status || true

echo "Restore complete"
