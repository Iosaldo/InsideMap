#!/usr/bin/env bash
# Exporta os esquemas public, auth e storage com pg_dump -Fc e cifra o
# resultado com age (chave pública ou palavra-passe) antes de o deixar no disco.
#
# Variáveis:
#   SUPABASE_BACKUP_DB_URL   URL postgresql:// (pooler de sessão ou ligação directa)
#   BACKUP_AGE_RECIPIENT     chave pública age (age1...) — preferido
#   BACKUP_ENCRYPTION_KEY    palavra-passe age, se não houver destinatário
#   BACKUP_OUT_DIR           directório de saída (predefinição: ./backup-out)
#   PG_MAJOR                 major do cliente; tem de coincidir com o servidor
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${BACKUP_OUT_DIR:-$PWD/backup-out}"
PG_MAJOR="${PG_MAJOR:-17}"
STAMP="${BACKUP_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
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
  unset PGPASSWORD PGHOST PGPORT PGUSER PGDATABASE PGSSLMODE || true
  exit "$status"
}
trap cleanup EXIT

if [ -z "${SUPABASE_BACKUP_DB_URL:-}" ]; then
  echo "SUPABASE_BACKUP_DB_URL não está definida." >&2
  exit 1
fi

RECIPIENT="${BACKUP_AGE_RECIPIENT:-}"
PASSPHRASE="${BACKUP_ENCRYPTION_KEY:-}"
if [ -z "$RECIPIENT" ] && [ -z "$PASSPHRASE" ]; then
  echo "Defina BACKUP_AGE_RECIPIENT (preferido) ou BACKUP_ENCRYPTION_KEY." >&2
  exit 1
fi

if [ -n "$RECIPIENT" ]; then
  echo "::add-mask::${RECIPIENT}"
fi
if [ -n "$PASSPHRASE" ]; then
  echo "::add-mask::${PASSPHRASE}"
fi

# shellcheck disable=SC1091
. "$ROOT/scripts/backup/pg-bin.sh"
if ! use_pg_major "$PG_MAJOR"; then
  echo "Corra scripts/backup/install-client.sh ${PG_MAJOR}." >&2
  exit 1
fi
if ! command -v pg_dump >/dev/null 2>&1; then
  echo "pg_dump não está no PATH. Corra scripts/backup/install-client.sh ${PG_MAJOR}." >&2
  exit 1
fi
if ! command -v age >/dev/null 2>&1; then
  echo "age não está no PATH." >&2
  exit 1
fi

ENV_FILE="$(mktemp)"
chmod 600 "$ENV_FILE"
python3 "$ROOT/scripts/backup/pg_env.py" --write "$ENV_FILE"
# Isolar o `source` do nounset: o ficheiro só contém atribuições PG*.
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

client_major="$(pg_dump --version | awk '{print $3}' | cut -d. -f1)"
server_version="$(psql -tAc "SHOW server_version")"
server_major="${server_version%%.*}"
echo "Servidor PostgreSQL ${server_version}; cliente pg_dump $(pg_dump --version | awk '{print $3}')."

if [ "$server_major" != "$client_major" ]; then
  echo "O major do cliente ($client_major) não coincide com o do servidor ($server_major)." >&2
  echo "Instale postgresql-client-${server_major} e volte a correr. Este fluxo está pinado a ${PG_MAJOR}." >&2
  exit 1
fi

if [ "$server_major" != "$PG_MAJOR" ]; then
  echo "O servidor é $server_major, mas este fluxo está documentado para $PG_MAJOR." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
# GNU mktemp exige os X no fim do molde.
PLAIN="$(mktemp -p "$OUT_DIR" "insidemap-${STAMP}.XXXXXX")"
chmod 600 "$PLAIN"
CIPHER="${OUT_DIR}/insidemap-${STAMP}.dump.age"

echo "A exportar esquemas public, auth e storage (formato custom, sem large objects)…"
# Sem --verbose: o stderr do pg_dump pode repetir a linha de comando.
pg_dump \
  --format=custom \
  --file="$PLAIN" \
  --no-owner \
  --no-privileges \
  --no-large-objects \
  --schema=public \
  --schema=auth \
  --schema=storage

if [ ! -s "$PLAIN" ]; then
  echo "pg_dump produziu um ficheiro vazio." >&2
  exit 1
fi

echo "A cifrar com age…"
if [ -n "$RECIPIENT" ]; then
  age -r "$RECIPIENT" -o "$CIPHER" "$PLAIN"
else
  # age lê AGE_PASSPHRASE quando stdin não é um terminal (modo não interactivo).
  AGE_PASSPHRASE="$PASSPHRASE" age -p -o "$CIPHER" "$PLAIN"
fi

shred -u "$PLAIN" 2>/dev/null || rm -f "$PLAIN"
PLAIN=""

chmod 600 "$CIPHER"
bytes="$(wc -c < "$CIPHER" | tr -d ' ')"
echo "Cópia cifrada: ${CIPHER} (${bytes} bytes)."
echo "BACKUP_ARTIFACT=${CIPHER}"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "artifact=${CIPHER}" >> "$GITHUB_OUTPUT"
  echo "bytes=${bytes}" >> "$GITHUB_OUTPUT"
fi
