#!/usr/bin/env bash
# Instala o cliente PostgreSQL (pg_dump / pg_restore / psql) de uma versão
# major concreta a partir do repositório PGDG. Predefinição: 17, alinhada com
# o Postgres 17.x que o Supabase reporta neste projecto.
set -euo pipefail

MAJOR="${1:-${PG_MAJOR:-17}}"

if ! [[ "$MAJOR" =~ ^[0-9]+$ ]]; then
  echo "Versão major inválida: $MAJOR" >&2
  exit 1
fi

if command -v pg_dump >/dev/null 2>&1; then
  installed="$(pg_dump --version | awk '{print $3}' | cut -d. -f1)"
  if [ "$installed" = "$MAJOR" ]; then
    echo "Cliente PostgreSQL $MAJOR já está instalado ($(pg_dump --version))."
    exit 0
  fi
  echo "Cliente instalado é $installed; a substituir por $MAJOR."
fi

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -qq
sudo apt-get install -y -qq ca-certificates curl gnupg postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt-get update -qq
sudo apt-get install -y -qq "postgresql-client-${MAJOR}"

echo "Cliente instalado: $(pg_dump --version)"
