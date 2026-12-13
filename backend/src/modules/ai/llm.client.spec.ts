import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppError } from "../../common/errors/app-error";
import type { AppConfigService } from "../../config/config.service";
import { LlmClient, isDeterministicFallbackEligible } from "./llm.client";

/**
 * The LLM client sits between the agent and a local runtime it does not
 * control, so its contract has three jobs:
 *
 *   1. Never hang: a dead runtime becomes a bounded `dependency_unavailable`,
 *      not an open socket.
 *   2. Never pretend: a disabled or unreachable runtime reports that fact to
 *      the caller, so the console can render a clear "AI not configured"
 *      instead of a silent empty response.
 *   3. Faithfully decode the OpenAI SSE wire format, including partial chunks
 *      split across TCP reads — which is the whole point of streaming.
 */

interface LlmConfig {
  LLM_ENABLED: boolean;
  LLM_BASE_URL: string;
  LLM_MODEL: string;
  LLM_API_KEY: string;
  LLM_REQUEST_TIMEOUT_MS: number;
  LLM_TEMPERATURE: number;
}

const BASE_CONFIG: LlmConfig = {
  LLM_ENABLED: true,
  LLM_BASE_URL: "http://ollama.test/v1",
  LLM_MODEL: "qwen2.5:7b-instruct",
  LLM_API_KEY: "local",
  LLM_REQUEST_TIMEOUT_MS: 5_000,
  LLM_TEMPERATURE: 0.2,
};

function fakeConfig(overrides: Partial<LlmConfig> = {}): AppConfigService {
  const merged: LlmConfig = { ...BASE_CONFIG, ...overrides };
  return { get: (key: keyof LlmConfig) => merged[key] } as unknown as AppConfigService;
}

function sseStream(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("LlmClient — disabled mode", () => {
  it("reports probe as unavailable without touching the network", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig({ LLM_ENABLED: false }));
    const probe = await client.probe();

    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("LLM_ENABLED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses to chat when disabled, with a 503-shaped error", async () => {
    const client = new LlmClient(fakeConfig({ LLM_ENABLED: false }));
    await expect(client.chat({ messages: [] })).rejects.toBeInstanceOf(AppError);
    try {
      await client.chat({ messages: [] });
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("dependency_unavailable");
      expect((error as AppError).status).toBe(503);
    }
  });
});

describe("LlmClient — chat (non-streaming)", () => {
  it("parses an OpenAI-shaped response and returns the message", async () => {
    const payload = {
      choices: [
        {
          message: { role: "assistant", content: "olá" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }),
      ) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    const result = await client.chat({ messages: [{ role: "user", content: "hi" }] });

    expect(result.message.role).toBe("assistant");
    expect(result.message.content).toBe("olá");
    expect(result.finishReason).toBe("stop");
    expect(result.usage?.totalTokens).toBe(4);
  });

  it("surfaces runtime HTTP errors as dependency_unavailable", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response("model not found", { status: 404 })) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    await expect(client.chat({ messages: [] })).rejects.toMatchObject({
      code: "dependency_unavailable",
      status: 503,
    });
  });

  it("maps a connection failure to dependency_unavailable with the URL in the detail", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    try {
      await client.chat({ messages: [] });
      throw new Error("expected to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("dependency_unavailable");
      expect((error as AppError).detail).toContain("ollama.test");
    }
  });

  it("passes tool definitions when provided and omits them when not", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }] }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    await client.chat({
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: { name: "ping", description: "", parameters: { type: "object", properties: {} } },
        },
      ],
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toHaveLength(1);
    expect(body.stream).toBe(false);
  });
});

describe("LlmClient — chat (streaming)", () => {
  it("decodes OpenAI SSE deltas into tokens and surfaces the terminal finish reason", async () => {
    const stream = sseStream([
      'data: {"choices":[{"delta":{"content":"Olá"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" mundo"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ]);

    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } })) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    const tokens: string[] = [];
    let finish: string | undefined;
    for await (const chunk of client.stream({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.type === "token") tokens.push(chunk.token);
      if (chunk.type === "done") finish = chunk.finishReason;
    }

    expect(tokens.join("")).toBe("Olá mundo");
    expect(finish).toBe("stop");
  });

  it("reassembles SSE records that are split across TCP reads", async () => {
    // The record is broken mid-JSON so a naive line-based parser would fail.
    const stream = sseStream([
      'data: {"choices":[{"delta":{"con',
      'tent":"split"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(stream, { status: 200 })) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    const tokens: string[] = [];
    for await (const chunk of client.stream({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.type === "token") tokens.push(chunk.token);
    }
    expect(tokens.join("")).toBe("split");
  });

  it("skips malformed SSE records without aborting the stream", async () => {
    const stream = sseStream([
      "data: {not json}\n\n",
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(stream, { status: 200 })) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig());
    const tokens: string[] = [];
    for await (const chunk of client.stream({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.type === "token") tokens.push(chunk.token);
    }
    expect(tokens.join("")).toBe("ok");
  });
});

describe("LlmClient — probe", () => {
  it("returns available when /v1/models responds 200", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
    const client = new LlmClient(fakeConfig());
    const probe = await client.probe();
    expect(probe.available).toBe(true);
    expect(probe.model).toBe("qwen2.5:7b-instruct");
  });

  it("returns unavailable with a reason when the runtime is unreachable", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
    const client = new LlmClient(fakeConfig());
    const probe = await client.probe();
    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("ECONNREFUSED");
  });
});

// Timeout branch: a slow runtime becomes a bounded error. Uses fake timers so
// the test completes instantly, which is also the point of the timeout logic.
describe("LlmClient — timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts the request when the runtime exceeds LLM_REQUEST_TIMEOUT_MS", async () => {
    globalThis.fetch = vi.fn((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    }) as unknown as typeof fetch;

    const client = new LlmClient(fakeConfig({ LLM_REQUEST_TIMEOUT_MS: 50 }));
    const chatPromise = client.chat({ messages: [{ role: "user", content: "hi" }] });
    // Attach a no-op handler so the rejection the fake-timer flush produces is
    // not briefly observed as "unhandled" between tick and the matcher below.
    chatPromise.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(60);
    await expect(chatPromise).rejects.toMatchObject({ code: "dependency_unavailable" });
    await expect(chatPromise).rejects.toSatisfy((error) => isDeterministicFallbackEligible(error));
  });
});

describe("isDeterministicFallbackEligible", () => {
  it("is true for timeout, transport, 5xx and 429 details even without a live runtime", () => {
    expect(
      isDeterministicFallbackEligible(AppError.dependencyUnavailable("LLM runtime did not respond within 50 ms (http://x)")),
    ).toBe(true);
    expect(
      isDeterministicFallbackEligible(AppError.dependencyUnavailable("LLM runtime unreachable at http://x: ECONNREFUSED")),
    ).toBe(true);
    expect(
      isDeterministicFallbackEligible(AppError.dependencyUnavailable("LLM runtime returned HTTP 500: boom")),
    ).toBe(true);
    expect(
      isDeterministicFallbackEligible(AppError.dependencyUnavailable("LLM runtime returned HTTP 429: slow down")),
    ).toBe(true);
  });

  it("is false for request validation (HTTP 400) and for AppError.validation", () => {
    expect(
      isDeterministicFallbackEligible(AppError.dependencyUnavailable("LLM runtime returned HTTP 400: invalid request")),
    ).toBe(false);
    expect(
      isDeterministicFallbackEligible(AppError.dependencyUnavailable("LLM runtime returned HTTP 422: schema")),
    ).toBe(false);
    expect(isDeterministicFallbackEligible(AppError.validation("Invalid chat payload"))).toBe(false);
  });
});
