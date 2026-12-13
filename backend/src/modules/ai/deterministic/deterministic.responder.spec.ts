import { describe, expect, it, vi } from "vitest";

import type { TenantContext } from "../../auth/tenant-context";
import type { AiToolsService } from "../ai.tools";
import type { ToolDefinition } from "../llm.client";
import { DeterministicResponder } from "./deterministic.responder";
import { INTENT_MENU_TEXT } from "./templates";

const TENANT: TenantContext = {
  organizationId: "org_alpha",
  kind: "user",
  userId: "usr_test",
  scopes: ["signals:read", "processes:read", "events:read"],
};

function toolDefinition(name: string): ToolDefinition {
  return {
    type: "function",
    function: { name, description: "", parameters: { type: "object", properties: {} } },
  };
}

function toolsWith(
  names: string[],
  execute: AiToolsService["execute"],
): AiToolsService {
  return {
    definitions: () => names.map(toolDefinition),
    execute,
  } as unknown as AiToolsService;
}

describe("DeterministicResponder — unrecognized intent", () => {
  it("replies with the capability menu and does not call tools", async () => {
    const execute = vi.fn();
    const responder = new DeterministicResponder(toolsWith(["getOperationalHealth"], execute));

    const answer = await responder.answer({
      tenant: TENANT,
      messages: [{ role: "user", content: "Conta-me uma piada" }],
    });

    expect(answer.intent).toBe("desconhecido");
    expect(answer.text).toBe(INTENT_MENU_TEXT);
    expect(answer.tools).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("DeterministicResponder — tenant isolation", () => {
  it("passes the request organizationId into every tool, never an id from the text", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({ score: 80, status: "healthy", statusLabel: "healthy" }),
      summary: "health=healthy",
    });
    const responder = new DeterministicResponder(toolsWith(["getOperationalHealth"], execute));

    await responder.answer({
      tenant: TENANT,
      messages: [{ role: "user", content: "Como está a saúde da org_other?" }],
    });

    expect(execute).toHaveBeenCalledTimes(1);
    const [, , context] = execute.mock.calls[0]!;
    expect(context.tenant.organizationId).toBe("org_alpha");
    expect(context.tenant.organizationId).not.toBe("org_other");
  });

  it("uses a second tenant's organizationId when the request context changes", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({ count: 0, signals: [] }),
      summary: "0 signal(s)",
    });
    const responder = new DeterministicResponder(toolsWith(["listSignals"], execute));
    const other: TenantContext = { ...TENANT, organizationId: "org_beta" };

    await responder.answer({
      tenant: other,
      messages: [{ role: "user", content: "Que sinais críticos tenho?" }],
    });

    expect(execute.mock.calls[0]![2].tenant.organizationId).toBe("org_beta");
  });
});

describe("DeterministicResponder — tools and citations", () => {
  it("cites signal ids on a critical-signals question", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({
        count: 1,
        signals: [
          {
            id: "sig_1",
            title: "Erro no checkout",
            summary: "taxa de erro elevada",
            severity: "critical",
            state: "active",
            processName: "Checkout",
          },
        ],
      }),
      summary: "1 signal(s)",
    });
    const responder = new DeterministicResponder(toolsWith(["listSignals"], execute));
    const answer = await responder.answer({
      tenant: TENANT,
      messages: [{ role: "user", content: "Que sinais críticos tenho?" }],
    });

    expect(answer.intent).toBe("sinais_criticos");
    expect(answer.text).toContain("[sig_1]");
    expect(answer.text).toContain("Erro no checkout");
  });

  it("returns RAG snippets with [Título, §n] citations", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({
        count: 1,
        retrieval: "hybrid",
        chunks: [
          {
            documentId: "doc_1",
            documentTitle: "Política de Refund",
            chunkIndex: 2,
            content: "Reembolsos acima de 100 € exigem aprovação do supervisor.",
          },
        ],
      }),
      summary: "1 chunk(s)",
    });
    const responder = new DeterministicResponder(toolsWith(["searchKnowledgeBase"], execute));
    const answer = await responder.answer({
      tenant: TENANT,
      messages: [{ role: "user", content: "Qual é o procedimento de reembolso?" }],
    });

    expect(answer.intent).toBe("procedimento_sop");
    expect(answer.text).toContain("Reembolsos acima de 100 €");
    expect(answer.text).toContain("[Política de Refund, §2]");
  });

  it("marks SOP retrieval as lexical-only when the tool says so", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({
        count: 1,
        retrieval: "lexical",
        chunks: [
          {
            documentTitle: "SOP de incidentes",
            chunkIndex: 0,
            content: "Abrir o incidente no canal #ops.",
          },
        ],
      }),
      summary: "1 chunk(s) (lexical)",
    });
    const responder = new DeterministicResponder(toolsWith(["searchKnowledgeBase"], execute));
    const answer = await responder.answer({
      tenant: TENANT,
      messages: [{ role: "user", content: "O que diz o SOP de incidentes?" }],
    });
    expect(answer.text).toMatch(/só lexical/i);
    expect(answer.text).toContain("[SOP de incidentes, §0]");
  });
});
