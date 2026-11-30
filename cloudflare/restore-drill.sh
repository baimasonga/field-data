#!/bin/bash
# Restore drill: decrypt an encrypted Field Data database backup and restore it
# into a throwaway PostgreSQL 17 container. Nothing touches production.
#   restore-drill.sh <encrypted backup>   (passphrase in ODK_BACKUP_PASSPHRASE)
set -euo pipefail
backup=$1
if [[ ! -s "$backup" ]]; then
  echo "::error title=No backup to restore::$backup is missing or empty."
  exit 1
fi
if [[ -z "${ODK_BACKUP_PASSPHRASE:-}" ]]; then
  echo "::error title=Passphrase unavailable::FIELD_DATA_BACKUP_PASSPHRASE is not set."
  exit 1
fi
dump="$(mktemp -d)/backup.pgdump"
trap 'docker rm -f restore-drill-db >/dev/null 2>&1 || true; rm -f "$dump"' EXIT
openssl enc -d -chacha20 -pbkdf2 -pass env:ODK_BACKUP_PASSPHRASE -in "$backup" -out "$dump"
if [[ "$(head -c 5 "$dump")" != PGDMP ]]; then
  echo "::error title=Not a database dump::Decryption did not produce a pg_dump archive (a Recovery bundle, or the wrong passphrase)."
  exit 1
fi
chmod 0644 "$dump"
docker run -d --name restore-drill-db -e POSTGRES_PASSWORD=restore-only \
  -v "$dump:/backup.pgdump:ro" postgres:17-bookworm >/dev/null
for attempt in $(seq 1 30); do
  docker exec restore-drill-db pg_isready -U postgres >/dev/null 2>&1 && break
  sleep 2
done
sleep 2
# A field_data-scoped dump leaves extensions out; provide them first.
docker exec restore-drill-db psql -q -U postgres -v ON_ERROR_STOP=1 \
  -c 'CREATE SCHEMA extensions' \
  -c 'CREATE EXTENSION citext SCHEMA extensions' \
  -c 'CREATE EXTENSION pg_trgm SCHEMA extensions'
docker exec restore-drill-db pg_restore -U postgres -d postgres --no-owner --no-acl --exit-on-error /backup.pgdump
q() { docker exec restore-drill-db psql -U postgres -Atc "$1"; }
tables=$(q "select count(*) from information_schema.tables where table_schema='field_data'")
echo "Restore drill: $tables field_data tables restored."
for t in users projects forms submissions; do
  echo "  $t: $(q "select count(*) from field_data.$t" 2>/dev/null || echo 'not present')"
done
test "$tables" -gt 0
