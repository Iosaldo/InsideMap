#!/usr/bin/env bash
# Ensaio local: cria esquemas mínimos, exporta, cifra, decifra e restaura
# para uma segunda base. Não fala com a produção.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
: "${SUPABASE_BACKUP_DB_URL:?definir SUPABASE_BACKUP_DB_URL para a base de origem}"
RESTORE_URL="${BACKUP_RESTORE_DB_URL:?definir BACKUP_RESTORE_DB_URL para a base scratch}"

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

if ! command -v age >/dev/null 2>&1; then
  echo "age não está no PATH." >&2
  exit 1
fi
if ! command -v psql >/dev/null 2>&1; then
  echo "psql não está no PATH." >&2
  exit 1
fi

age-keygen -o "$WORKDIR/key.txt" >/dev/null
RECIPIENT="$(age-keygen -y "$WORKDIR/key.txt")"

echo "A preparar dados de ensaio…"
psql "$SUPABASE_BACKUP_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS public.smoke_backup_orgs (
  id   text PRIMARY KEY,
  name text NOT NULL
);
INSERT INTO public.smoke_backup_orgs (id, name)
VALUES ('org_smoke', 'Ensaio de cópia')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
CREATE TABLE IF NOT EXISTS auth.smoke_backup_users (
  id    text PRIMARY KEY,
  email text NOT NULL
);
INSERT INTO auth.smoke_backup_users (id, email)
VALUES ('user_smoke', 'ensaio@example.test')
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;
CREATE TABLE IF NOT EXISTS storage.smoke_backup_objects (
  id   text PRIMARY KEY,
  name text NOT NULL
);
INSERT INTO storage.smoke_backup_objects (id, name)
VALUES ('obj_smoke', 'manual.pdf')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
SQL

export BACKUP_OUT_DIR="$WORKDIR/out"
export BACKUP_AGE_RECIPIENT="$RECIPIENT"
export BACKUP_STAMP="smoke"
export PG_MAJOR="${PG_MAJOR:-17}"
"$ROOT/scripts/backup/dump.sh"

shopt -s nullglob
dumps=( "$BACKUP_OUT_DIR"/*.dump.age )
if [ "${#dumps[@]}" -eq 0 ]; then
  echo "O ensaio não produziu um dump cifrado." >&2
  exit 1
fi
DUMP="${dumps[0]}"

# Base scratch vazia: o restauro cria os objectos.
export SUPABASE_BACKUP_DB_URL="$RESTORE_URL"
export BACKUP_DUMP="$DUMP"
export BACKUP_AGE_IDENTITY="$WORKDIR/key.txt"
unset BACKUP_AGE_RECIPIENT
"$ROOT/scripts/backup/restore.sh"

echo "A verificar linhas restauradas…"
orgs="$(psql "$RESTORE_URL" -tAc "SELECT name FROM public.smoke_backup_orgs WHERE id = 'org_smoke'")"
users="$(psql "$RESTORE_URL" -tAc "SELECT email FROM auth.smoke_backup_users WHERE id = 'user_smoke'")"
objects="$(psql "$RESTORE_URL" -tAc "SELECT name FROM storage.smoke_backup_objects WHERE id = 'obj_smoke'")"

if [ "$orgs" != "Ensaio de cópia" ] || [ "$users" != "ensaio@example.test" ] || [ "$objects" != "manual.pdf" ]; then
  echo "O restauro não devolveu as linhas esperadas." >&2
  echo "public='${orgs}' auth='${users}' storage='${objects}'" >&2
  exit 1
fi

echo "Ensaio ok: dump -Fc, cifra age e restauro dos três esquemas."
