import { describe, expect, it } from "vitest";

import { applyPrismaPool } from "./prisma-pool-url";

describe("applyPrismaPool", () => {
  it("replaces a serverless connection_limit=1 and keeps pgbouncer", () => {
    const applied = applyPrismaPool(
      "postgresql://u:p@db.example:6543/postgres?pgbouncer=true&connection_limit=1",
      5,
      10,
    );

    expect(applied.pgbouncer).toBe(true);
    expect(applied.poolSize).toBe(5);
    const params = new URL(applied.url).searchParams;
    expect(params.get("connection_limit")).toBe("5");
    expect(params.get("pool_timeout")).toBe("10");
    expect(params.get("pgbouncer")).toBe("true");
  });

  it("enables pgbouncer on the transaction-pooler port even when the flag was omitted", () => {
    const applied = applyPrismaPool("postgresql://u:p@db.example:6543/postgres", 5, 10);
    expect(applied.pgbouncer).toBe(true);
    expect(new URL(applied.url).searchParams.get("pgbouncer")).toBe("true");
  });
});
