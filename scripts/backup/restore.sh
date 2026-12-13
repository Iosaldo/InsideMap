#!/usr/bin/env bash
# Decifra um dump age e restaura-o com pg_restore para a base indicada.
# Destinado a uma base de ensaio (scratch), nunca à produção.
#
# Variáveis:
#   SUPABASE_BACKUP_DB_URL   URL da base de destino (scratch)
#   BACKUP_AGE_IDENTITY      ficheiro com a chave privada age (age1...)
#   BACKUP_ENCRYPTION_KEY    palavra-passe, se o dump foi cifrado com -p
#   BACKUP_DUMP              caminho do ficheiro .dump.age
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DUMP="${BACKUP_DUMP:-}"
IDENTITY="${BACKUP_AGE_IDENTITY:-}"
PASSPHRASE="${BACKUP_ENCRYPTION_KEY:-}"
ENV_FILE=""
PLAIN=""

cleanup() {
  local status=$?
  if [ -n "$PLAIN" ] && [ -f "$PLAIN" ]; then
    shred -u "$PLAIN" 2>/dev/null || rm -f "$PLAIN"
  fi
  if [ -n "$ENV_FILE" ] && [ -f "$ENV_FILE" ]; then
    shred -u "$ENV_FILE" 2>/dev/null || rm -f "$ENV_FILE"
  fi
  unset PGPASSWORD AGE_PASSPHRASE || true
  exit "$status"
}
trap cleanup EXIT

if [ -z "$DUMP" ] || [ ! -f "$DUMP" ]; then
  echo "BACKUP_DUMP tem de apontar para o ficheiro .dump.age." >&2
  exit 1
fi
if [ -z "${SUPABASE_BACKUP_DB_URL:-}" ]; then
  echo "SUPABASE_BACKUP_DB_URL (destino scratch) não está definida." >&2
  exit 1
fi
if [ -z "$IDENTITY" ] && [ -z "$PASSPHRASE" ]; then
  echo "Defina BACKUP_AGE_IDENTITY (ficheiro da chave privada) ou BACKUP_ENCRYPTION_KEY." >&2
  exit 1
fi
if [ -n "$PASSPHRASE" ]; then
  echo "::add-mask::${PASSPHRASE}"
fi

PG_MAJOR="${PG_MAJOR:-17}"
# shellcheck disable=SC1091
. "$ROOT/scripts/backup/pg-bin.sh"
if ! use_pg_major "$PG_MAJOR"; then
  echo "Corra scripts/backup/install-client.sh ${PG_MAJOR}." >&2
  exit 1
fi
if ! command -v pg_restore >/dev/null 2>&1; then
  echo "pg_restore não está no PATH." >&2
  exit 1
fi
if ! command -v age >/dev/null 2>&1; then
  echo "age não está no PATH." >&2
  exit 1
fi

ENV_FILE="$(mktemp)"
chmod 600 "$ENV_FILE"
python3 "$ROOT/scripts/backup/pg_env.py" --write "$ENV_FILE"
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

PLAIN="$(mktemp)"
chmod 600 "$PLAIN"
echo "A decifrar ${DUMP}…"
if [ -n "$IDENTITY" ]; then
  age -d -i "$IDENTITY" -o "$PLAIN" "$DUMP"
else
  AGE_PASSPHRASE="$PASSPHRASE" age -d -o "$PLAIN" "$DUMP"
fi

echo "A restaurar para ${PGUSER}@${PGHOST}:${PGPORT}/${PGDATABASE} (sem owner/privileges)…"
# `-d` usa as variáveis libpq (PGHOST/PGUSER/…) — a palavra-passe não vai na linha de comandos.
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  --dbname="$PGDATABASE" \
  "$PLAIN"

echo "Restauro concluído."
