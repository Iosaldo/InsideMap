import { describe, expect, it } from "vitest";

import { deriveProcessId } from "../../processes/correlation";
import { OpenLlmetryAdapter } from "./openllmetry.adapter";
import {
  durationMsFromNanos,
  isContentAttribute,
  isKeptSpan,
  isLlmSpan,
  OtelAdapter,
} from "./otel.adapter";

const SECRET_PROMPT = "user-secret-prompt-do-not-store";
const SECRET_COMPLETION = "model-secret-completion-do-not-store";
const SECRET_INPUT = "workflow-entity-input-secret";
const SECRET_OUTPUT = "workflow-entity-output-secret";

function attr(key: string, value: string | number | boolean | string[]): Record<string, unknown> {
  if (Array.isArray(value)) {
    return {
      key,
      value: { arrayValue: { values: value.map((item) => ({ stringValue: item })) } },
    };
  }
  if (typeof value === "number") return { key, value: { intValue: String(value) } };
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  return { key, value: { stringValue: value } };
}

function body(span: Record<string, unknown>, resource: Record<string, unknown>[] = []) {
  return {
    resource: {
      attributes: [attr("service.name", "support.agent"), ...resource],
    },
    span,
  };
}

const adapter = new OpenLlmetryAdapter();

describe("OpenLlmetryAdapter", () => {
  it("stamps source openllmetry so the catalogue join key matches", () => {
    expect(adapter.source).toBe("openllmetry");
    expect(new OtelAdapter().source).toBe("otel");
  });

  it("maps an OpenAI chat span, including nested LLM calls and new token names", () => {
    const event = adapter.normalize({
      headers: {},
      body: body({
        traceId: "trace-openai",
        spanId: "span-chat",
        parentSpanId: "span-workflow",
        name: "openai.chat",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000002500000",
        attributes: [
          attr("gen_ai.provider.name", "openai"),
          attr("gen_ai.request.model", "gpt-4o"),
          attr("gen_ai.response.model", "gpt-4o-2024-08-06"),
          attr("gen_ai.operation.name", "chat"),
          attr("gen_ai.usage.input_tokens", 42),
          attr("gen_ai.usage.output_tokens", 17),
          attr("gen_ai.response.finish_reasons", ["stop"]),
          attr("traceloop.workflow.name", "suggest_answers"),
          attr("gen_ai.prompt.0.role", "user"),
          attr("gen_ai.prompt.0.content", SECRET_PROMPT),
          attr("gen_ai.completion.0.content", SECRET_COMPLETION),
        ],
      }),
    });

    expect(event.source).toBe("openllmetry");
    expect(event.eventType).toBe("llm.chat");
    expect(event.entityId).toBe("support.agent/suggest_answers");
    expect(event.correlationId).toBe("trace-openai");
    expect(event.durationMs).toBe(2.5);
    expect(event.outcome).toBe("success");
    expect(event.payload["gen_ai.request.model"]).toBe("gpt-4o");
    expect(event.payload["gen_ai.provider.name"]).toBe("openai");
    expect(event.payload["gen_ai.usage.input_tokens"]).toBe(42);
    expect(event.payload["gen_ai.usage.output_tokens"]).toBe(17);
    expect(event.payload["gen_ai.response.finish_reason"]).toBe("stop");
    expect(event.payload["traceloop.workflow.name"]).toBe("suggest_answers");
    expect(JSON.stringify(event)).not.toContain(SECRET_PROMPT);
    expect(JSON.stringify(event)).not.toContain(SECRET_COMPLETION);
    expect(deriveProcessId(event)).toBe("support-agent");
  });

  it("accepts Anthropic-style gen_ai.system and legacy prompt_tokens names", () => {
    const event = adapter.normalize({
      headers: {},
      body: body({
        traceId: "trace-anthropic",
        spanId: "span-claude",
        name: "anthropic.chat",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000001000000",
        attributes: [
          attr("gen_ai.system", "Anthropic"),
          attr("gen_ai.request.model", "claude-3-5-sonnet-20241022"),
          attr("llm.request.type", "chat"),
          attr("gen_ai.usage.prompt_tokens", 80),
          attr("gen_ai.usage.completion_tokens", 21),
          attr("gen_ai.response.finish_reason", "end_turn"),
        ],
      }),
    });

    expect(event.eventType).toBe("llm.chat");
    expect(event.payload["gen_ai.provider.name"]).toBe("Anthropic");
    expect(event.payload["gen_ai.usage.input_tokens"]).toBe(80);
    expect(event.payload["gen_ai.usage.output_tokens"]).toBe(21);
    expect(event.payload["gen_ai.usage.prompt_tokens"]).toBe(80);
  });

  it("maps embeddings to llm.embedding", () => {
    const event = adapter.normalize({
      headers: {},
      body: body({
        traceId: "trace-embed",
        spanId: "span-embed",
        name: "openai.embeddings",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000000400000",
        attributes: [
          attr("gen_ai.operation.name", "embeddings"),
          attr("gen_ai.request.model", "text-embedding-3-small"),
          attr("gen_ai.usage.prompt_tokens", 12),
        ],
      }),
    });

    expect(event.eventType).toBe("llm.embedding");
    expect(event.payload["gen_ai.request.model"]).toBe("text-embedding-3-small");
  });

  it("maps a tool span and keeps it as a nested child", () => {
    const span = {
      traceId: "trace-agent",
      spanId: "span-tool",
      parentSpanId: "span-agent",
      name: "lookup_order",
      startTimeUnixNano: "1700000000000000000",
      endTimeUnixNano: "1700000000000300000",
      attributes: [
        attr("traceloop.span.kind", "tool"),
        attr("traceloop.workflow.name", "support"),
        attr("traceloop.entity.name", "lookup_order"),
        attr("gen_ai.operation.name", "execute_tool"),
        attr("traceloop.entity.input", SECRET_INPUT),
        attr("traceloop.entity.output", SECRET_OUTPUT),
      ],
    };

    expect(isKeptSpan({ resource: {}, span })).toBe(true);
    const event = adapter.normalize({ headers: {}, body: body(span) });
    expect(event.eventType).toBe("llm.tool");
    expect(JSON.stringify(event)).not.toContain(SECRET_INPUT);
    expect(JSON.stringify(event)).not.toContain(SECRET_OUTPUT);
  });

  it("marks status ERROR and exception events as failure", () => {
    const errored = adapter.normalize({
      headers: {},
      body: body({
        traceId: "trace-err",
        spanId: "span-err",
        name: "openai.chat",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000000800000",
        status: { code: "STATUS_CODE_ERROR", message: SECRET_PROMPT },
        attributes: [attr("gen_ai.operation.name", "chat"), attr("gen_ai.request.model", "gpt-4o")],
      }),
    });
    expect(errored.outcome).toBe("failure");

    const excepted = adapter.normalize({
      headers: {},
      body: body({
        traceId: "trace-ex",
        spanId: "span-ex",
        name: "openai.chat",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000000800000",
        events: [{ name: "exception", attributes: [attr("exception.message", SECRET_PROMPT)] }],
        attributes: [attr("gen_ai.operation.name", "chat")],
      }),
    });
    expect(excepted.outcome).toBe("failure");
    expect(JSON.stringify(excepted)).not.toContain(SECRET_PROMPT);
  });

  it("never stores prompt, completion or message content", () => {
    const event = adapter.normalize({
      headers: {},
      body: body({
        traceId: "trace-privacy",
        spanId: "span-privacy",
        name: "openai.chat",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000000100000",
        attributes: [
          attr("gen_ai.operation.name", "chat"),
          attr("gen_ai.prompt.0.content", SECRET_PROMPT),
          attr("gen_ai.completion.0.content", SECRET_COMPLETION),
          attr("gen_ai.input.messages", SECRET_PROMPT),
          attr("gen_ai.output.messages", SECRET_COMPLETION),
          attr("llm.prompts", SECRET_PROMPT),
          attr("traceloop.entity.input", SECRET_INPUT),
          attr("traceloop.entity.output", SECRET_OUTPUT),
          attr("url.full", "https://api.openai.com/v1/chat/completions?token=abc"),
        ],
      }),
    });

    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(SECRET_PROMPT);
    expect(serialized).not.toContain(SECRET_COMPLETION);
    expect(serialized).not.toContain(SECRET_INPUT);
    expect(serialized).not.toContain(SECRET_OUTPUT);
    expect(serialized).not.toContain("api.openai.com");
    expect(Object.keys(event.payload).some((key) => isContentAttribute(key))).toBe(false);
  });
});

describe("OTLP keep filter", () => {
  it("keeps nested LLM spans and drops successful HTTP children", () => {
    const llm = {
      resource: {},
      span: {
        parentSpanId: "root",
        attributes: [attr("gen_ai.operation.name", "chat")],
      },
    };
    const http = {
      resource: {},
      span: {
        parentSpanId: "root",
        name: "GET /health",
        attributes: [attr("http.route", "/health")],
      },
    };
    const root = { resource: {}, span: { spanId: "root", name: "workflow" } };

    expect(isLlmSpan(llm)).toBe(true);
    expect(isKeptSpan(llm)).toBe(true);
    expect(isKeptSpan(http)).toBe(false);
    expect(isKeptSpan(root)).toBe(true);
  });
});

describe("durationMsFromNanos", () => {
  it("does not coerce absolute nanosecond instants through Number", () => {
    const start = 1700000000000000000n;
    const end = 1700000001500000000n;
    expect(durationMsFromNanos(start, end)).toBe(1500);
    expect(durationMsFromNanos(start, start + 500_000n)).toBe(0.5);
  });
});
