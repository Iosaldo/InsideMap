import { describe, expect, it, vi } from "vitest";

import type { AppConfigService } from "../../../config/config.service";
import type { AccountRepository, Clock, ProcessRepository } from "../../../ports";
import type { MlService } from "../ml/ml.service";
import type { RagService } from "../rag/rag.service";
import type { AiAuditService } from "./ai-audit.service";
import { AiSchedulerService } from "./ai-scheduler.service";

function config(enabled: boolean): AppConfigService {
  return {
    get: (key: string) => {
      if (key === "AI_SCHEDULER_ENABLED") return enabled;
      if (key === "AI_SCHEDULER_INTERVAL_MS") return 60_000;
      if (key === "EMBEDDING_MODEL") return "bge-m3";
      return undefined;
    },
  } as unknown as AppConfigService;
}

describe("AiSchedulerService", () => {
  it("no-ops when the scheduler is off", async () => {
    const ml = { isEnabled: () => true, refreshAnomalies: vi.fn() } as unknown as MlService;
    const service = new AiSchedulerService(
      config(false),
      ml,
      { isEnabled: () => false } as RagService,
      { purgeExpired: vi.fn() } as unknown as AiAuditService,
      { listOrganizationIds: async () => ["org"] } as AccountRepository,
      { list: async () => [] } as unknown as ProcessRepository,
      { now: () => 1 } as Clock,
    );

    const result = await service.tick();
    expect(result.skipped).toBe(true);
    expect(ml.refreshAnomalies).not.toHaveBeenCalled();
  });

  it("refreshes org-wide ML and counts stale RAG documents", async () => {
    const ml = {
      isEnabled: () => true,
      refreshAnomalies: vi.fn().mockResolvedValue({}),
      refreshForecast: vi.fn().mockResolvedValue({}),
      refreshSlaRisk: vi.fn().mockResolvedValue({}),
      refreshConformance: vi.fn().mockResolvedValue({}),
    };
    const rag = {
      isEnabled: () => true,
      list: vi.fn().mockResolvedValue([
        { status: "ready", embeddingModel: "old-model" },
        { status: "ready", embeddingModel: "bge-m3" },
      ]),
    };
    const audit = { purgeExpired: vi.fn().mockResolvedValue(2) };

    const service = new AiSchedulerService(
      config(true),
      ml as unknown as MlService,
      rag as unknown as RagService,
      audit as unknown as AiAuditService,
      { listOrganizationIds: async () => ["org_a"] } as AccountRepository,
      { list: async () => [{ id: "prc_1" }] } as unknown as ProcessRepository,
      { now: () => 50 } as Clock,
    );

    const result = await service.tick();
    expect(result.skipped).toBe(false);
    expect(result.organizations).toBe(1);
    expect(result.mlRefreshes).toBe(4);
    expect(result.staleRagDocuments).toBe(1);
    expect(result.purgedInteractions).toBe(2);
    expect(ml.refreshAnomalies).toHaveBeenCalledWith("org_a", 60, { now: 50 });
    expect(ml.refreshSlaRisk).toHaveBeenCalledWith("org_a", "prc_1", { now: 50 });
  });
});
