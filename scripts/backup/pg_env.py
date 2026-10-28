#!/usr/bin/env python3
"""Parse a Postgres URL into libpq environment variables without printing secrets.

Writes `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` and `PGSSLMODE`
to a file suitable for `set -a; . "$file"`. Registers GitHub Actions masks for
the URL, the password, and common encodings so later log lines cannot leak them.
"""

from __future__ import annotations

import argparse
import os
import sys
import shlex
from urllib.parse import parse_qs, quote, unquote, urlparse


def _strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        return value[1:-1]
    return value


def _mask(value: str) -> None:
    if not value:
        return
    # GitHub only masks exact substrings; cover the raw secret and encodings
    # that libpq/pg_dump might echo in an error.
    variants = {value, quote(value, safe=""), quote(value, safe=""), unquote(value)}
    for item in variants:
        if item:
            sys.stdout.write(f"::add-mask::{item}\n")


def _parse(raw: str) -> dict[str, str]:
    parsed = urlparse(raw)
    if parsed.scheme not in {"postgres", "postgresql"}:
        raise SystemExit("A URL tem de usar o esquema postgresql:// (ou postgres://).")
    if not parsed.hostname:
        raise SystemExit("A URL não tem anfitrião.")

    query = parse_qs(parsed.query, keep_blank_values=True)
    sslmode = (query.get("sslmode") or ["require"])[0] or "require"
    database = unquote((parsed.path or "/postgres").lstrip("/") or "postgres")
    user = unquote(parsed.username or "")
    password = unquote(parsed.password or "")
    port = str(parsed.port or 5432)

    if not user:
        raise SystemExit("A URL não tem nome de utilizador.")

    return {
        "PGHOST": parsed.hostname,
        "PGPORT": port,
        "PGUSER": user,
        "PGPASSWORD": password,
        "PGDATABASE": database,
        "PGSSLMODE": sslmode,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--write",
        required=True,
        help="Caminho do ficheiro (modo 0600) para as variáveis libpq.",
    )
    parser.add_argument(
        "--url-env",
        default="SUPABASE_BACKUP_DB_URL",
        help="Nome da variável de ambiente com a URL (predefinição: SUPABASE_BACKUP_DB_URL).",
    )
    args = parser.parse_args()

    raw = _strip_quotes(os.environ.get(args.url_env, ""))
    if not raw:
        raise SystemExit(f"{args.url_env} está vazia.")

    _mask(raw)
    env = _parse(raw)
    _mask(env["PGPASSWORD"])
    if env["PGUSER"]:
        # The pooler user looks like backup_reader.<ref>; masking the password
        # matters more, but a leaked URL often reprints the user+password pair.
        _mask(f"{env['PGUSER']}:{env['PGPASSWORD']}")

    def assign(name: str, value: str) -> str:
        if "\n" in value or "\r" in value:
            raise SystemExit(f"{name} contém quebras de linha — recusado.")
        return f"{name}={shlex.quote(value)}"

    timeout = os.environ.get("PGCONNECT_TIMEOUT", "30")
    lines = [
        assign("PGHOST", env["PGHOST"]),
        assign("PGPORT", env["PGPORT"]),
        assign("PGUSER", env["PGUSER"]),
        assign("PGPASSWORD", env["PGPASSWORD"]),
        assign("PGDATABASE", env["PGDATABASE"]),
        assign("PGSSLMODE", env["PGSSLMODE"]),
        assign("PGCONNECT_TIMEOUT", timeout),
    ]
    path = args.write
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")

    # Non-secret summary for the log. Host/user/db identify the target; the
    # password never leaves the env file.
    print(
        f"Ligação: {env['PGUSER']}@{env['PGHOST']}:{env['PGPORT']}/{env['PGDATABASE']} sslmode={env['PGSSLMODE']}",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
