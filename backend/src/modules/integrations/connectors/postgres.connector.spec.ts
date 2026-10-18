import { describe, expect, it } from "vitest";

import { PostgresConnector, type PostgresClientLike } from "./postgres.connector";
import { serializePostgresSecret } from "./postgres.secret";

function context(overrides: Partial<{ secret: string }> = {}) {
  return {
    organizationId: "org",
    integrationId: "int",
    accessToken: null,
    secret:
      overrides.secret ??
      serializePostgresSecret({
        host: "8.8.8.8",
        port: 5432,
        database: "ops",
        user: "reader",
        password: "secret",
        ssl: "require",
      }),
    resources: [
      {
        id: "public.orders",
        metadata: {
          occurredAtColumn: "updated_at",
          entityIdColumn: "id",
          eventTypeMode: "static",
          eventTypeValue: "orders.changed",
          watermarkColumn: "id",
          watermarkType: "number",
          payloadColumns: ["status"],
        },
      },
    ],
  };
}

describe("PostgresConnector", () => {
  it("lists base tables and their columns", async () => {
    const queries: string[] = [];
    const client: PostgresClientLike = {
      query: async (text) => {
        queries.push(text);
        if (text.includes("information_schema.tables")) {
          return { rows: [{ table_schema: "public", table_name: "orders" }] };
        }
        return {
          rows: [
            {
              table_schema: "public",
              table_name: "orders",
              column_name: "id",
              data_type: "bigint",
            },
          ],
        };
      },
      end: async () => undefined,
    };

    const connector = new PostgresConnector({
      allowPrivate: false,
      allowLoopback: false,
      allowInsecureSsl: false,
      connect: async () => client,
    });

    const resources = await connector.listResources(context());
    expect(resources).toEqual([
      {
        id: "public.orders",
        label: "public.orders",
        description: "1 columns",
        private: true,
        type: "table",
        columns: [{ name: "id", dataType: "bigint" }],
      },
    ]);
    expect(queries.some((query) => query.includes("information_schema.tables"))).toBe(true);
  });

  it("polls mapped tables with a parameterized watermark", async () => {
    const seen: Array<{ text: string; values?: unknown[] }> = [];
    const client: PostgresClientLike = {
      query: async (text, values) => {
        seen.push({ text, values });
        if (text.startsWith("SET") || text.startsWith("SELECT current_database")) {
          return { rows: [] };
        }
        return {
          rows: [{ id: 2, updated_at: "2026-03-01T00:00:00.000Z", status: "ok" }],
        };
      },
      end: async () => undefined,
    };

    const connector = new PostgresConnector({
      allowPrivate: false,
      allowLoopback: false,
      allowInsecureSsl: false,
      connect: async () => client,
    });

    const polled = await connector.poll(context(), null);
    expect(polled.events).toHaveLength(1);
    expect((polled.events[0] as { table: string }).table).toBe("public.orders");
    const select = seen.find((item) => item.text.includes("FROM") && item.text.includes("orders"));
    expect(select?.values?.[0]).toBe(0);
  });

  it("does not persist a probe against metadata", async () => {
    const connector = new PostgresConnector({
      allowPrivate: true,
      allowLoopback: true,
      allowInsecureSsl: true,
      connect: async () => {
        throw new Error("must not connect");
      },
    });

    await expect(
      connector.validate(
        context({
          secret: serializePostgresSecret({
            host: "169.254.169.254",
            port: 5432,
            database: "ops",
            user: "reader",
            password: "secret",
            ssl: "disable",
          }),
        }),
      ),
    ).rejects.toThrow(/not reachable/);
  });
});
