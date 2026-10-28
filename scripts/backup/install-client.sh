#!/usr/bin/env bash
# Instala o cliente PostgreSQL (pg_dump / pg_restore / psql) de uma versão
# major concreta a partir do repositório PGDG. Predefinição: 17, alinhada com
# o Postgres 17.x que o Supabase reporta neste projecto.
#
# Não basta `apt-get install postgresql-client-17`: no Ubuntu recente o
# `pg_dump` do PATH continua a ser o 18. Este script instala o pacote da
# versão e exporta /usr/lib/postgresql/<major>/bin.
set -euo pipefail

MAJOR="${1:-${PG_MAJOR:-17}}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck disable=SC1091
. "$ROOT/scripts/backup/pg-bin.sh"

if ! [[ "$MAJOR" =~ ^[0-9]+$ ]]; then
  echo "Versão major inválida: $MAJOR" >&2
  exit 1
fi

BIN="$(pg_bin_dir "$MAJOR")"

if [ -x "$BIN/pg_dump" ]; then
  use_pg_major "$MAJOR"
  echo "Cliente PostgreSQL $MAJOR já está em $BIN ($(pg_dump --version))."
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -qq
sudo apt-get install -y -qq ca-certificates curl gnupg postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt-get update -qq
sudo apt-get install -y -qq "postgresql-client-${MAJOR}"

if [ ! -x "$BIN/pg_dump" ]; then
  echo "O pacote postgresql-client-${MAJOR} não deixou $BIN/pg_dump." >&2
  dpkg -L "postgresql-client-${MAJOR}" | grep -E 'pg_dump$' || true
  exit 1
fi

use_pg_major "$MAJOR"
echo "Cliente instalado: $(pg_dump --version) ($BIN)"
