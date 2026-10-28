import { describe, expect, it } from "vitest";

import { PrismaEventRepository } from "./prisma.adapters";
import type { PrismaService } from "./prisma.service";

/**
 * The SQL that backs integration health must count pipeline failures, not
 * business outcomes. The e2e suite never reaches this adapter — it runs on the
 * in-memory driver — so the filter is pinned here against the query string.
 */
describe("PrismaEventRepository.deliveryStatsBySource", () => {
  it("counts only processingStatus=FAILED as failures", async () => {
    let sql = "";
    const prisma = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        sql = Array.from(strings).join("?");
        return [
          {
            source: "stripe",
            total: 3n,
            failures: 1n,
            businessFailures: 2n,
            avgLagMs: 40,
            lastEventAt: 1_772_000_000_000n,
          },
        ];
      },
    } as unknown as PrismaService;

    const rows = await new PrismaEventRepository(prisma).deliveryStatsBySource(
      "org_test",
      1,
      2,
    );

    expect(sql).toMatch(
      /COUNT\(\*\)\s+FILTER\s+\(WHERE\s+"processingStatus"\s*=\s*'FAILED'\)\s+AS failures/i,
    );
    expect(sql).toMatch(
      /COUNT\(\*\)\s+FILTER\s+\(WHERE\s+outcome\s+IN\s+\('FAILURE',\s*'TIMEOUT'\)\)\s+AS "businessFailures"/i,
    );
    expect(sql).not.toMatch(
      /COUNT\(\*\)\s+FILTER\s+\(WHERE\s+outcome\s+IN\s+\('FAILURE',\s*'TIMEOUT'\)\)\s+AS failures/i,
    );

    expect(rows).toEqual([
      {
        source: "stripe",
        total: 3,
        failures: 1,
        businessFailures: 2,
        avgLagMs: 40,
        lastEventAt: 1_772_000_000_000,
      },
    ]);
  });
});
