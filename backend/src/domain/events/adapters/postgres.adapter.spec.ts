import { describe, expect, it } from "vitest";

import { PostgresAdapter } from "./postgres.adapter";
import { NormalizationError } from "./source-adapter";

describe("PostgresAdapter", () => {
  const adapter = new PostgresAdapter();

  const mapping = {
    occurredAtColumn: "updated_at",
    entityIdColumn: "id",
    eventTypeMode: "static" as const,
    eventTypeValue: "orders.changed",
    watermarkColumn: "updated_at",
    watermarkType: "timestamp" as const,
    payloadColumns: ["status"],
    outcomeColumn: "status",
  };

  it("maps a row using the stored column mapping", () => {
    const event = adapter.normalize({
      body: {
        table: "public.orders",
        mapping,
        row: {
          id: 42,
          updated_at: "2026-03-01T00:00:00.000Z",
          status: "failed",
        },
      },
      headers: {},
    });

    expect(event.source).toBe("postgres");
    expect(event.eventType).toBe("orders.changed");
    expect(event.entityId).toBe("42");
    expect(event.sourceEventId).toBe("public.orders:42:2026-03-01T00:00:00.000Z");
    expect(event.outcome).toBe("failure");
    expect(event.payload).toEqual({ status: "failed" });
  });

  it("refuses a body without a row", () => {
    expect(() => adapter.normalize({ body: { table: "public.orders" }, headers: {} })).toThrow(
      NormalizationError,
    );
  });
});
