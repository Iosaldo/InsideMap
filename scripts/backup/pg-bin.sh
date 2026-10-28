#!/usr/bin/env bash
# Coloca o cliente PostgreSQL da versão major pedida à frente no PATH.
# No Ubuntu actual o pacote `postgresql-client` traz o 18; o dump tem de
# usar o 17, em /usr/lib/postgresql/17/bin.
pg_bin_dir() {
  local major="${1:-${PG_MAJOR:-17}}"
  printf '%s' "/usr/lib/postgresql/${major}/bin"
}

use_pg_major() {
  local major="${1:-${PG_MAJOR:-17}}"
  local bin
  bin="$(pg_bin_dir "$major")"
  if [ ! -x "$bin/pg_dump" ]; then
    echo "Cliente PostgreSQL $major não encontrado em $bin." >&2
    return 1
  fi
  PATH="${bin}:${PATH}"
  export PATH
  if [ -n "${GITHUB_PATH:-}" ]; then
    grep -qxF "$bin" "$GITHUB_PATH" 2>/dev/null || echo "$bin" >> "$GITHUB_PATH"
  fi
  local got
  got="$(pg_dump --version | awk '{print $3}' | cut -d. -f1)"
  if [ "$got" != "$major" ]; then
    echo "pg_dump no PATH é $got, esperado $major (bin=$bin)." >&2
    return 1
  fi
}
