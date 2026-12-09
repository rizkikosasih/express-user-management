#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PROJECT_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
OUTPUT_FILE="$PROJECT_ROOT/prisma/dump.sql"

if [ -f "$PROJECT_ROOT/.env" ]; then
  set -a
  . "$PROJECT_ROOT/.env"
  set +a
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL wajib tersedia untuk menghasilkan prisma/dump.sql" >&2
  exit 1
fi

PARSED="$(node -e '
const u = new URL(process.env.DATABASE_URL);
console.log([
  decodeURIComponent(u.username),
  decodeURIComponent(u.password),
  u.hostname,
  u.port || "3306",
  u.pathname.replace(/^\//, "")
].join("\n"));
')"

DB_USER="$(printf '%s\n' "$PARSED" | sed -n '1p')"
DB_PASS="$(printf '%s\n' "$PARSED" | sed -n '2p')"
DB_HOST="$(printf '%s\n' "$PARSED" | sed -n '3p')"
DB_PORT="$(printf '%s\n' "$PARSED" | sed -n '4p')"
DB_NAME="$(printf '%s\n' "$PARSED" | sed -n '5p')"

TMP_FILE="$(mktemp)"
trap 'rm -f "$TMP_FILE"' EXIT

if command -v mysqldump >/dev/null 2>&1; then
  MYSQL_PWD="$DB_PASS" mysqldump \
    --host="$DB_HOST" \
    --port="$DB_PORT" \
    --user="$DB_USER" \
    --no-data \
    --routines \
    --triggers \
    --single-transaction \
    --skip-comments \
    --set-gtid-purged=OFF \
    "$DB_NAME" > "$TMP_FILE"
else
  docker exec -e MYSQL_PWD="$DB_PASS" local-mysql mysqldump \
    --host=127.0.0.1 \
    --port=3306 \
    --user="$DB_USER" \
    --no-data \
    --routines \
    --triggers \
    --single-transaction \
    --skip-comments \
    --set-gtid-purged=OFF \
    "$DB_NAME" > "$TMP_FILE"
fi

sed -E 's/DEFINER=`[^`]+`@`[^`]+` //g' "$TMP_FILE" > "$OUTPUT_FILE"
echo "SQL dump tersimpan di $OUTPUT_FILE"
