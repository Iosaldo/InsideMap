import { describe, expect, it, vi } from "vitest";

import { AppError } from "../../common/errors/app-error";
import type { AppConfigService } from "../../config/config.service";
import type { TenantContext } from "../auth/tenant-context";
import { AiService } from "./ai.service";
import type { AiToolsService } from "./ai.tools";
import { DeterministicResponder } from "./deterministic/deterministic.responder";
import type { ChatCompletionResult, LlmClient, StreamingChunk, ToolDefinition } from "./llm.client";

/**
 * The service under test owns two of the product's load-bearing properties:
 *
 *   - When the local LLM is down, the user sees a clear "unavailable", not a
 *     spinner that never resolves and not a silent empty answer.
 *   - When the model asks for a tool, the tool runs inside the caller's
 *     tenant scope — never with an organization id lifted from the model's
 *     own arguments.
 */

const TENANT: TenantContext = {
  organizationId: "org_test",
  kind: "user",
  userId: "usr_test",
  scopes: ["signals:read", "processes:read", "events:read"],
};

function makeConfig(maxIterations = 4, fallback = false): AppConfigService {
  return {
    get: (key: string) => {
      if (key === "LLM_MAX_TOOL_ITERATIONS") return maxIterations;
      if (key === "AI_DETERMINISTIC_FALLBACK") return fallback;
      return undefined;
    },
  } as unknown as AppConfigService;
}

function toolDefinition(name: string): ToolDefinition {
  return {
    type: "function",
    function: { name, description: "", parameters: { type: "object", properties: {} } },
  };
}

async function collect(generator: AsyncGenerator<unknown>): Promise<unknown[]> {
  const events: unknown[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

describe("AiService — graceful degradation", () => {
  it("emits a single error event when the LLM is disabled", async () => {
    const llm = {
      isEnabled: () => false,
      chat: vi.fn(),
      stream: vi.fn(),
    } as unknown as LlmClient;
    const tools = { definitions: () => [], execute: vi.fn() } as unknown as AiToolsService;

    const service = new AiService(llm, tools, makeConfig());
    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "oi" }] }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", code: "ai_disabled" });
  });

  it("surfaces runtime failures as a terminal error event instead of throwing", async () => {
    const llm = {
      isEnabled: () => true,
      chat: vi.fn().mockRejectedValue(AppError.dependencyUnavailable("Ollama is down")),
      stream: vi.fn(),
    } as unknown as LlmClient;
    const tools = { definitions: () => [], execute: vi.fn() } as unknown as AiToolsService;

    const service = new AiService(llm, tools, makeConfig());
    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "oi" }] }),
    );

    const errorEvent = events.find((event): event is { type: "error"; code: string; message: string } =>
      (event as { type: string }).type === "error",
    );
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.code).toBe("dependency_unavailable");
    expect(errorEvent?.message).toContain("Ollama is down");
  });
});

describe("AiService — tool-calling loop", () => {
  it("executes a tool the model asks for and feeds its result back in a second turn", async () => {
    const toolCallResponse: ChatCompletionResult = {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "listSignals", arguments: "{}" },
          },
        ],
      },
      finishReason: "tool_calls",
    };
    const finalResponse: ChatCompletionResult = {
      message: { role: "assistant", content: "Tens 2 sinais ativos." },
      finishReason: "stop",
    };
    const chat = vi.fn().mockResolvedValueOnce(toolCallResponse).mockResolvedValueOnce(finalResponse);
    const streamChunks: StreamingChunk[] = [
      { type: "token", token: "Tens " },
      { type: "token", token: "2 sinais ativos." },
      { type: "done", finishReason: "stop" },
    ];
    const stream = async function* (): AsyncGenerator<StreamingChunk, void, void> {
      for (const chunk of streamChunks) yield chunk;
    };

    const llm = {
      isEnabled: () => true,
      chat,
      stream,
    } as unknown as LlmClient;

    const execute = vi.fn().mockResolvedValue({ content: "{\"count\":2}", summary: "2 signals" });
    const tools = {
      definitions: () => [toolDefinition("listSignals")],
      execute,
    } as unknown as AiToolsService;

    const service = new AiService(llm, tools, makeConfig(4));
    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "quantos sinais ativos?" }] }),
    );

    // The tool executor must be called with the caller's tenant, never with
    // one derived from the model's own arguments.
    expect(execute).toHaveBeenCalledTimes(1);
    const executeArgs = execute.mock.calls[0]!;
    expect(executeArgs[0]).toBe("listSignals");
    expect(executeArgs[1]).toBe("{}");
    expect(executeArgs[2].tenant.organizationId).toBe("org_test");

    const types = events.map((event) => (event as { type: string }).type);
    expect(types).toContain("tool");
    expect(types).toContain("token");
    expect(types[types.length - 1]).toBe("done");

    const text = events
      .filter((event): event is { type: "token"; token: string } => (event as { type: string }).type === "token")
      .map((event) => event.token)
      .join("");
    expect(text).toBe("Tens 2 sinais ativos.");
  });

  it("stops the agent loop at the iteration cap even if the model keeps asking for tools", async () => {
    const alwaysTool: ChatCompletionResult = {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c", type: "function", function: { name: "listSignals", arguments: "{}" } }],
      },
      finishReason: "tool_calls",
    };
    const chat = vi.fn().mockResolvedValue(alwaysTool);
    const stream = async function* (): AsyncGenerator<StreamingChunk, void, void> {
      yield { type: "token", token: "resposta final" };
      yield { type: "done", finishReason: "stop" };
    };

    const llm = { isEnabled: () => true, chat, stream } as unknown as LlmClient;
    const tools = {
      definitions: () => [toolDefinition("listSignals")],
      execute: vi.fn().mockResolvedValue({ content: "{}", summary: "ok" }),
    } as unknown as AiToolsService;

    const service = new AiService(llm, tools, makeConfig(2));
    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "spin" }] }),
    );

    expect(chat).toHaveBeenCalledTimes(2);
    const done = events.find((event) => (event as { type: string }).type === "done") as
      | { type: "done"; iterations: number }
      | undefined;
    expect(done?.iterations).toBe(2);
  });
});

describe("AiService — health", () => {
  it("joins the runtime probe with the registered tool catalogue", async () => {
    const llm = {
      isEnabled: () => true,
      probe: () => Promise.resolve({ available: true, model: "qwen", baseUrl: "x" }),
    } as unknown as LlmClient;
    const tools = {
      definitions: () => [toolDefinition("listSignals"), toolDefinition("getOperationalHealth")],
    } as unknown as AiToolsService;

    const service = new AiService(llm, tools, makeConfig());
    const health = await service.health();
    expect(health.name).toBe("Katta");
    expect(health.enabled).toBe(true);
    expect(health.available).toBe(true);
    expect(health.tools).toEqual(["listSignals", "getOperationalHealth"]);
    expect(health.deterministicFallback).toBe(false);
  });

  it("reports deterministicFallback when the flag is on and the responder is wired", async () => {
    const llm = {
      isEnabled: () => false,
      probe: () => Promise.resolve({ available: false, model: "qwen", baseUrl: "x", detail: "LLM_ENABLED is false" }),
    } as unknown as LlmClient;
    const tools = { definitions: () => [] } as unknown as AiToolsService;
    const responder = new DeterministicResponder(tools);
    const service = new AiService(llm, tools, makeConfig(4, true), responder);
    const health = await service.health();
    expect(health.deterministicFallback).toBe(true);
    expect(health.enabled).toBe(false);
    expect(health.available).toBe(false);
  });
});

describe("AiService — deterministic fallback", () => {
  function healthTools(): { tools: AiToolsService; execute: ReturnType<typeof vi.fn> } {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({
        score: null,
        status: "unknown",
        statusLabel: "not enough data",
        unknownReason: "no_events_observed",
      }),
      summary: "health=unknown score=unknown",
    });
    const tools = {
      definitions: () => [toolDefinition("getOperationalHealth")],
      execute,
    } as unknown as AiToolsService;
    return { tools, execute };
  }

  it("does not change the disabled-LLM path when the flag is off", async () => {
    const llm = { isEnabled: () => false, chat: vi.fn(), stream: vi.fn() } as unknown as LlmClient;
    const { tools, execute } = healthTools();
    const responder = new DeterministicResponder(tools);
    const service = new AiService(llm, tools, makeConfig(4, false), responder);

    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "Como está a saúde operacional?" }] }),
    );

    expect(events).toEqual([
      { type: "error", code: "ai_disabled", message: expect.any(String) },
    ]);
    expect(execute).not.toHaveBeenCalled();
    expect(llm.chat).not.toHaveBeenCalled();
  });

  it("answers through DeterministicResponder when the flag is on and the LLM is disabled", async () => {
    const llm = { isEnabled: () => false, chat: vi.fn(), stream: vi.fn() } as unknown as LlmClient;
    const { tools, execute } = healthTools();
    const responder = new DeterministicResponder(tools);
    const service = new AiService(llm, tools, makeConfig(4, true), responder);

    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "Como está a saúde operacional?" }] }),
    );

    expect(llm.chat).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![2].tenant.organizationId).toBe("org_test");

    const status = events.filter((event): event is { type: "status"; provider?: string; degraded?: boolean } =>
      (event as { type: string }).type === "status",
    );
    expect(status.every((event) => event.provider === "deterministic" && event.degraded === true)).toBe(true);

    const text = events
      .filter((event): event is { type: "token"; token: string } => (event as { type: string }).type === "token")
      .map((event) => event.token)
      .join("");
    expect(text).toMatch(/desconhecida/i);
    expect(text).not.toMatch(/pontuação 0/i);

    const done = events.find((event) => (event as { type: string }).type === "done") as
      | { type: "done"; provider?: string; degraded?: boolean }
      | undefined;
    expect(done).toMatchObject({ type: "done", provider: "deterministic", degraded: true });
  });

  it("falls back on a timeout or 5xx at the start of a turn, but not on HTTP 400", async () => {
    const timeoutLlm = {
      isEnabled: () => true,
      chat: vi.fn().mockRejectedValue(AppError.dependencyUnavailable("LLM runtime did not respond within 50 ms (http://x)")),
      stream: vi.fn(),
    } as unknown as LlmClient;
    const { tools, execute } = healthTools();
    const responder = new DeterministicResponder(tools);

    const timeoutEvents = await collect(
      new AiService(timeoutLlm, tools, makeConfig(4, true), responder).runTurn({
        tenant: TENANT,
        messages: [{ role: "user", content: "Como está a saúde operacional?" }],
      }),
    );
    expect(timeoutEvents.some((event) => (event as { type: string }).type === "token")).toBe(true);
    expect(timeoutEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "done", provider: "deterministic", degraded: true }),
      ]),
    );

    execute.mockClear();
    const serverErrorLlm = {
      isEnabled: () => true,
      chat: vi.fn().mockRejectedValue(AppError.dependencyUnavailable("LLM runtime returned HTTP 503: no vram")),
      stream: vi.fn(),
    } as unknown as LlmClient;
    const fiveXxEvents = await collect(
      new AiService(serverErrorLlm, tools, makeConfig(4, true), responder).runTurn({
        tenant: TENANT,
        messages: [{ role: "user", content: "Como está a saúde operacional?" }],
      }),
    );
    expect(fiveXxEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "done", provider: "deterministic", degraded: true }),
      ]),
    );

    execute.mockClear();
    const validationLlm = {
      isEnabled: () => true,
      chat: vi.fn().mockRejectedValue(AppError.dependencyUnavailable("LLM runtime returned HTTP 400: invalid request")),
      stream: vi.fn(),
    } as unknown as LlmClient;
    const validationEvents = await collect(
      new AiService(validationLlm, tools, makeConfig(4, true), responder).runTurn({
        tenant: TENANT,
        messages: [{ role: "user", content: "Como está a saúde operacional?" }],
      }),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(validationEvents.some((event) => (event as { type: string }).type === "error")).toBe(true);
    expect(validationEvents.some((event) => (event as { provider?: string }).provider === "deterministic")).toBe(
      false,
    );
  });

  it("never switches to deterministic mid-turn after the first LLM call succeeded", async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "c", type: "function", function: { name: "listSignals", arguments: "{}" } }],
        },
        finishReason: "tool_calls",
      } satisfies ChatCompletionResult)
      .mockRejectedValueOnce(AppError.dependencyUnavailable("LLM runtime returned HTTP 500: later"));
    const llm = {
      isEnabled: () => true,
      chat,
      stream: vi.fn(),
    } as unknown as LlmClient;
    const execute = vi.fn().mockResolvedValue({ content: "{}", summary: "ok" });
    const tools = {
      definitions: () => [toolDefinition("listSignals"), toolDefinition("getOperationalHealth")],
      execute,
    } as unknown as AiToolsService;
    const service = new AiService(llm, tools, makeConfig(4, true), new DeterministicResponder(tools));

    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "quantos sinais?" }] }),
    );

    expect(chat).toHaveBeenCalledTimes(2);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "tool", name: "listSignals" }),
        expect.objectContaining({ type: "error", code: "dependency_unavailable" }),
      ]),
    );
    expect(events.some((event) => (event as { provider?: string }).provider === "deterministic")).toBe(false);
  });

  it("keeps the LLM path when the flag is on and the runtime answers", async () => {
    const chat = vi.fn().mockResolvedValue({
      message: { role: "assistant", content: "Dois sinais." },
      finishReason: "stop",
    } satisfies ChatCompletionResult);
    const stream = async function* (): AsyncGenerator<StreamingChunk, void, void> {
      yield { type: "token", token: "Dois sinais." };
      yield { type: "done", finishReason: "stop" };
    };
    const llm = { isEnabled: () => true, chat, stream } as unknown as LlmClient;
    const tools = { definitions: () => [], execute: vi.fn() } as unknown as AiToolsService;
    const service = new AiService(llm, tools, makeConfig(4, true), new DeterministicResponder(tools));

    const events = await collect(
      service.runTurn({ tenant: TENANT, messages: [{ role: "user", content: "quantos sinais?" }] }),
    );
    const text = events
      .filter((event): event is { type: "token"; token: string } => (event as { type: string }).type === "token")
      .map((event) => event.token)
      .join("");
    expect(text).toBe("Dois sinais.");
    expect(events.some((event) => (event as { degraded?: boolean }).degraded === true)).toBe(false);
  });
});
