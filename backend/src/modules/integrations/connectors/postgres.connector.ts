import { Client } from "pg";

import {
  parseTableId,
  parseTableMapping,
  quoteIdent,
  type PostgresTableMapping,
} from "../../../domain/events/adapters/postgres.mapping";
import {
  type ConnectorBoundResource,
  type ConnectorContext,
  type ConnectorHealthResult,
  type ConnectorPollResult,
  type ConnectorProvider,
  type ConnectorResource,
  type ConnectorValidationResult,
  ConnectorError,
} from "./connector";
import { assertPostgresHost, type PostgresHostPolicy } from "./postgres.host";
import {
  parsePostgresSecret,
  type PostgresConnectionSecret,
} from "./postgres.secret";

export interface PostgresConnectorOptions extends PostgresHostPolicy {
  allowInsecureSsl: boolean;
  connect?: PostgresConnectFn;
}

export interface PostgresQueryResult {
  rows: Record<string, unknown>[];
}

export interface PostgresClientLike {
  query(text: string, values?: unknown[]): Promise<PostgresQueryResult>;
  end(): Promise<void>;
}

export type PostgresConnectFn = (secret: PostgresConnectionSecret) => Promise<PostgresClientLike>;

const CONNECT_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = 5_000;
const POLL_LIMIT = 200;

/**
 * PostgreSQL as a pull source.
 *
 * InsideMap connects outbound with an encrypted connection JSON, lists tables,
 * and polls mapped columns by watermark. It never installs triggers or opens a
 * replication slot — those need privileges a read-only reporting user does not
 * have, and they are a later connector, not this one.
 */
export class PostgresConnector implements ConnectorProvider {
  readonly vendor = "postgres";
  readonly label = "PostgreSQL";
  readonly authMode = "connection" as const;
  readonly registersDeliveryUrl = false;

  constructor(private readonly options: PostgresConnectorOptions) {}

  async validate(connection: ConnectorContext): Promise<ConnectorValidationResult> {
    const secret = await this.prepare(connection.secret);
    const client = await this.open(secret);
    try {
      const result = await client.query(
        "SELECT current_database() AS database, current_setting('server_version') AS version",
      );
      const row = result.rows[0] ?? {};
      const database = typeof row.database === "string" ? row.database : secret.database;
      const version = typeof row.version === "string" ? row.version : "unknown";
      return {
        ok: true,
        accountLabel: database,
        detail: `Connected to ${database} (PostgreSQL ${version}).`,
      };
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async test(connection: ConnectorContext): Promise<ConnectorHealthResult> {
    const result = await this.validate(connection);
    return { ok: result.ok, detail: result.detail };
  }

  async listResources(connection: ConnectorContext): Promise<ConnectorResource[]> {
    const secret = await this.prepare(connection.secret);
    const client = await this.open(secret);
    try {
      const tables = await client.query(
        `SELECT table_schema, table_name
           FROM information_schema.tables
          WHERE table_type = 'BASE TABLE'
            AND table_schema NOT IN ('pg_catalog', 'information_schema')
          ORDER BY table_schema, table_name`,
      );

      const columns = await client.query(
        `SELECT table_schema, table_name, column_name, data_type
           FROM information_schema.columns
          WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
          ORDER BY table_schema, table_name, ordinal_position`,
      );

      const byTable = new Map<string, ConnectorResource["columns"]>();
      for (const row of columns.rows) {
        const schema = String(row.table_schema ?? "");
        const table = String(row.table_name ?? "");
        const name = String(row.column_name ?? "");
        if (!schema || !table || !name) continue;
        const id = `${schema}.${table}`;
        const list = byTable.get(id) ?? [];
        list.push({ name, dataType: String(row.data_type ?? "text") });
        byTable.set(id, list);
      }

      return tables.rows.flatMap((row) => {
        const schema = String(row.table_schema ?? "");
        const table = String(row.table_name ?? "");
        if (!schema || !table) return [];
        const id = `${schema}.${table}`;
        return [
          {
            id,
            label: id,
            description: `${(byTable.get(id) ?? []).length} columns`,
            private: true,
            type: "table",
            columns: byTable.get(id) ?? [],
          },
        ];
      });
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async poll(connection: ConnectorContext, cursor: string | null): Promise<ConnectorPollResult> {
    const secret = await this.prepare(connection.secret);
    const cursors = parseCursor(cursor);
    const events: unknown[] = [];
    const next = { ...cursors };

    const selected = connection.resources.filter((resource) => resource.id.includes("."));
    if (selected.length === 0) {
      return { events: [], cursor };
    }

    const client = await this.open(secret);
    try {
      for (const resource of selected) {
        let mapping: PostgresTableMapping;
        try {
          mapping = parseTableMapping(resource.metadata);
        } catch {
          throw new ConnectorError(`Table ${resource.id} has no column mapping yet.`);
        }

        const batch = await this.pollTable(client, resource, mapping, cursors[resource.id] ?? null);
        events.push(...batch.events);
        if (batch.cursor !== null) next[resource.id] = batch.cursor;
      }
    } finally {
      await client.end().catch(() => undefined);
    }

    return { events, cursor: JSON.stringify(next) };
  }

  private async pollTable(
    client: PostgresClientLike,
    resource: ConnectorBoundResource,
    mapping: PostgresTableMapping,
    cursor: string | null,
  ): Promise<{ events: unknown[]; cursor: string | null }> {
    const { schema, table } = wrapTableId(resource.id);
    const columns = unique([
      mapping.occurredAtColumn,
      mapping.entityIdColumn,
      mapping.watermarkColumn,
      ...(mapping.eventTypeMode === "column" ? [mapping.eventTypeValue] : []),
      ...(mapping.outcomeColumn ? [mapping.outcomeColumn] : []),
      ...mapping.payloadColumns,
    ]);

    const selectList = columns.map(quoteIdent).join(", ");
    const watermark = quoteIdent(mapping.watermarkColumn);
    const from = `${quoteIdent(schema)}.${quoteIdent(table)}`;
    const watermarkValue = cursorValue(mapping, cursor);

    const result = await client.query(
      `SELECT ${selectList} FROM ${from} WHERE ${watermark} > $1 ORDER BY ${watermark} ASC LIMIT ${POLL_LIMIT}`,
      [watermarkValue],
    );

    const events = result.rows.map((row) => ({
      table: resource.id,
      row: serializeRow(row),
      mapping,
    }));

    const last = result.rows.at(-1);
    const nextCursor =
      last === undefined ? cursor : stringifyWatermark(last[mapping.watermarkColumn]);

    return { events, cursor: nextCursor ?? cursor };
  }

  private async prepare(raw: string | null): Promise<PostgresConnectionSecret> {
    const secret = parsePostgresSecret(raw);
    if (secret.ssl === "disable" && !this.options.allowInsecureSsl) {
      throw new ConnectorError("SSL is required outside development.");
    }
    await assertPostgresHost(secret.host, this.options);
    return secret;
  }

  private async open(secret: PostgresConnectionSecret): Promise<PostgresClientLike> {
    const connect = this.options.connect ?? defaultConnect;
    try {
      const client = await connect(secret);
      await client.query(`SET default_transaction_read_only = on`);
      await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
      return client;
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      throw new ConnectorError("The database refused the connection.");
    }
  }
}

async function defaultConnect(secret: PostgresConnectionSecret): Promise<PostgresClientLike> {
  const client = new Client({
    host: secret.host,
    port: secret.port,
    database: secret.database,
    user: secret.user,
    password: secret.password,
    ssl: secret.ssl === "require" ? { rejectUnauthorized: true } : false,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  await client.connect();
  return client;
}

function wrapTableId(id: string): { schema: string; table: string } {
  try {
    return parseTableId(id);
  } catch {
    throw new ConnectorError("Tables are identified as schema.table.");
  }
}

function parseCursor(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function cursorValue(mapping: PostgresTableMapping, cursor: string | null): unknown {
  if (cursor === null || cursor === "") {
    if (mapping.watermarkType === "number") return 0;
    if (mapping.watermarkType === "timestamp") return new Date(0).toISOString();
    return "";
  }
  if (mapping.watermarkType === "number") {
    const numeric = Number(cursor);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return cursor;
}

function stringifyWatermark(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Date ? value.toISOString() : value;
  }
  return out;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
