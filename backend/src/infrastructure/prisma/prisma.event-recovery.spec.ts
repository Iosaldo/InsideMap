import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PrismaEventRepository } from "./prisma.adapters";
import { currentRls } from "./rls-context";
import type { PrismaService } from "./prisma.service";

/**
 * Recovery that spans tenants cannot set `rls_bypass` once the API role is
 * `insidemap_app` (no BYPASSRLS). Organization ids and the backlog count come
 * from SECURITY DEFINER functions; event rows are then read under per-org RLS.
 */

function sqlText(query: TemplateStringsArray | string): string {
  if (typeof query === "string") return query;
  return Array.from(query).join(" ");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PrismaEventRepository event recovery without rls_bypass", () => {
  it("lists org ids via SECURITY DEFINER then reads pending events per organization", async () => {
    const findManyScopes: Array<ReturnType<typeof currentRls>> = [];
    const queryRawScopes: Array<ReturnType<typeof currentRls>> = [];
    const querySql: string[] = [];

    const $queryRaw = vi.fn(async (query: TemplateStringsArray) => {
      queryRawScopes.push(currentRls());
      querySql.push(sqlText(query));
      return [{ id: "org_a" }, { id: "org_b" }];
    });

    const findMany = vi.fn(async (args: { where: { organizationId: string } }) => {
      findManyScopes.push(currentRls());
      if (args.where.organizationId === "org_a") {
        return [{ id: "evt_a", organizationId: "org_a", processId: "checkout", source: "stripe" }];
      }
      return [{ id: "evt_b", organizationId: "org_b", processId: null, source: "github" }];
    });

    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const repo = new PrismaEventRepository({
      $queryRaw,
      event: { findMany },
    } as unknown as PrismaService);

    const stale = await repo.listStalePending(1_000, 10);

    expect(querySql.some((sql) => sql.includes("app_list_organization_ids"))).toBe(true);
    expect(queryRawScopes.every((scope) => scope.bypass === false)).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findManyScopes.map((scope) => scope.organizationId)).toEqual(["org_a", "org_b"]);
    expect(findManyScopes.every((scope) => scope.bypass === false && scope.userId === "")).toBe(
      true,
    );
    expect(stale).toEqual([
      { organizationId: "org_a", eventId: "evt_a", scopeKey: "process:checkout" },
      { organizationId: "org_b", eventId: "evt_b", scopeKey: "source:github" },
    ]);
    expect(
      log.mock.calls.some((call) => String(call[call.length - 1]).includes("event recovery scan")),
    ).toBe(true);
  });

  it("reads the pending backlog through the SECURITY DEFINER aggregate without rls_bypass", async () => {
    const scopes: Array<ReturnType<typeof currentRls>> = [];
    const $queryRaw = vi.fn(async (query: TemplateStringsArray) => {
      scopes.push(currentRls());
      expect(sqlText(query)).toContain("app_pending_event_backlog");
      return [{ pending_count: 76n, oldest_received_at: 123n }];
    });

    const repo = new PrismaEventRepository({
      $queryRaw,
      event: { findMany: vi.fn() },
    } as unknown as PrismaService);

    await expect(repo.pendingBacklog()).resolves.toEqual({
      pendingCount: 76,
      oldestReceivedAt: 123,
    });
    expect(scopes).toHaveLength(1);
    expect(scopes[0]?.bypass).toBe(false);
  });
});
