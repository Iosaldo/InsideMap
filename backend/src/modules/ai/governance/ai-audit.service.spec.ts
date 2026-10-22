import { describe, expect, it } from "vitest";

import { MemoryAiInteractionRepository, MemoryAuditLog } from "../../../infrastructure/memory/memory.adapters";
import type { AppConfigService } from "../../../config/config.service";
import type { Clock, IdGenerator } from "../../../ports";
import type { TenantContext } from "../../auth/tenant-context";
import { AiAuditService } from "./ai-audit.service";

const TENANT: TenantContext = {
  organizationId: "org_test",
  kind: "user",
  userId: "usr_test",
  scopes: ["signals:read"],
};

function config(pii = true): AppConfigService {
  return {
    get: (key: string) => {
      if (key === "AI_PII_REDACTION_ENABLED") return pii;
      if (key === "AI_INTERACTION_RETENTION_DAYS") return 90;
      return undefined;
    },
  } as unknown as AppConfigService;
}

describe("AiAuditService", () => {
  it("stores a redacted preview and never the raw email", async () => {
    const interactions = new MemoryAiInteractionRepository();
    const audit = new MemoryAuditLog();
    let n = 0;
    const service = new AiAuditService(
      config(true),
      audit,
      interactions,
      { now: () => 1_700_000_000_000 } as Clock,
      { generate: (prefix: string) => `${prefix}_${(n += 1)}` } as IdGenerator,
    );

    const record = await service.record({
      tenant: TENANT,
      surface: "chat",
      action: "turn",
      outcome: "ok",
      prompt: "Contactar ana@acme.pt sobre o SLA",
      model: "qwen2.5:7b-instruct",
      toolsCalled: ["listSignals"],
      latencyMs: 12,
      injectionFlags: [],
    });

    expect(record?.promptPreview).toContain("[EMAIL]");
    expect(record?.promptPreview).not.toContain("ana@acme.pt");
    expect(record?.piiEntityTypes).toContain("EMAIL");
    expect(record?.promptHash).toMatch(/^[a-f0-9]{64}$/);

    const listed = await interactions.list("org_test", 10);
    expect(listed).toHaveLength(1);
    const trail = await audit.list("org_test", 10);
    expect(trail[0]?.action).toBe("ai.chat.turn");
    expect(trail[0]?.metadata.promptHash).toBe(record?.promptHash);
  });

  it("purges rows older than the retention window", async () => {
    const interactions = new MemoryAiInteractionRepository();
    const service = new AiAuditService(
      config(true),
      new MemoryAuditLog(),
      interactions,
      { now: () => 100 * 24 * 60 * 60 * 1000 } as Clock,
      { generate: () => "id" } as IdGenerator,
    );

    await interactions.record({
      id: "old",
      organizationId: "org_test",
      actorUserId: null,
      actorApiKeyId: null,
      surface: "chat",
      action: "turn",
      model: null,
      promptHash: "a".repeat(64),
      promptPreview: "x",
      toolsCalled: [],
      outcome: "ok",
      latencyMs: 1,
      promptTokens: null,
      completionTokens: null,
      injectionFlags: [],
      piiEntityTypes: [],
      requestId: null,
      metadata: {},
      occurredAt: 0,
    });

    expect(await service.purgeExpired()).toBe(1);
    expect(await interactions.list("org_test", 10)).toHaveLength(0);
  });
});
