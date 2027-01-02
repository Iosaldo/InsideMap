import { asRecord, readPath, readString } from "../payload";
import {
  buildNormalizedEvent,
  NormalizationError,
  type RawEventInput,
  type SourceAdapter,
} from "./source-adapter";
import type { NormalizedEvent } from "../canonical-event";

/** One span plus the attributes of the resource that emitted it. */
export interface OtlpSpan {
  resource: unknown;
  span: unknown;
}

export const OTLP_SOURCES = ["otel", "openllmetry"] as const;
export type OtlpSource = (typeof OTLP_SOURCES)[number];

export function isOtlpSource(value: string | undefined): value is OtlpSource {
  return value === "otel" || value === "openllmetry";
}

// Allowlist, not redaction: span attributes routinely carry URLs, SQL and user
// identifiers under arbitrary keys, so only the operational ones are stored.
const STORED_ATTRIBUTES = new Set([
  "http.request.method",
  "http.method",
  "http.response.status_code",
  "http.status_code",
  "http.route",
  "rpc.service",
  "rpc.method",
  "db.system",
  "db.operation.name",
  "messaging.system",
  "messaging.destination.name",
  "deployment.environment.name",
  "service.version",
  "error.type",
]);

/**
 * Operational GenAI / OpenLLMetry keys. Content-bearing keys are listed in
 * `CONTENT_ATTRIBUTE_PREFIXES` and are dropped even if they appear here.
 */
const LLM_STORED_ATTRIBUTES = new Set([
  "gen_ai.system",
  "gen_ai.provider.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.operation.name",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.usage.prompt_tokens",
  "gen_ai.usage.completion_tokens",
  "gen_ai.usage.total_tokens",
  "gen_ai.usage.reasoning_tokens",
  "gen_ai.response.finish_reason",
  "gen_ai.response.finish_reasons",
  "gen_ai.response.stop_reason",
  "gen_ai.request.max_tokens",
  "llm.request.type",
  "llm.request.model",
  "llm.usage.total_tokens",
  "traceloop.span.kind",
  "traceloop.workflow.name",
  "traceloop.entity.name",
  "traceloop.entity.path",
  "service.name",
  "service.version",
  "deployment.environment.name",
  "error.type",
]);

/**
 * Prompt, completion and embedding bodies. Never stored — allow-list is not
 * enough, because OpenLLMetry indexes them as `gen_ai.prompt.0.content`.
 */
const CONTENT_ATTRIBUTE_PREFIXES = [
  "gen_ai.prompt",
  "gen_ai.completion",
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.content.",
  "llm.prompts",
  "llm.completions",
  "traceloop.entity.input",
  "traceloop.entity.output",
  "traceloop.prompt.template",
] as const;

const LLM_OPERATIONS = new Set(["chat", "completion", "embedding", "tool"]);

export class OtelAdapter implements SourceAdapter {
  constructor(readonly source: OtlpSource = "otel") {}

  normalize({ body }: RawEventInput): NormalizedEvent {
    const span = asRecord(readPath(body, "span"));
    const traceId = readString(span, "traceId");
    const spanId = readString(span, "spanId");
    const name = readString(span, "name");
    const start = readNanos(span?.startTimeUnixNano);
    const end = readNanos(span?.endTimeUnixNano);

    if (!traceId || !spanId || !name || start === null || end === null || end < start) {
      throw new NormalizationError(
        "A span needs traceId, spanId, name and ordered start/end times",
        `${this.source}.invalid_span`,
      );
    }

    const resource = readAttributes(readPath(body, "resource", "attributes"));
    const attributes = { ...resource, ...readAttributes(span?.attributes) };
    const service = String(resource["service.name"] ?? "unknown_service");
    const parentSpanId = readString(span, "parentSpanId") ?? undefined;
    const outcome = isErrorSpan(span) ? "failure" : "success";
    const durationMs = durationMsFromNanos(start, end);

    if (hasLlmSignal(attributes)) {
      return this.normalizeLlm({
        traceId,
        spanId,
        parentSpanId,
        name,
        service,
        attributes,
        outcome,
        durationMs,
        timestamp: Number(end / 1_000_000n),
      });
    }

    return buildNormalizedEvent({
      sourceEventId: `${traceId}:${spanId}`,
      source: this.source,
      // The prefix before the first dot becomes the process: one per service.
      eventType: `${service.replace(/\./g, "-")}.${name}`,
      timestamp: Number(end / 1_000_000n),
      entityType: "service",
      entityId: service,
      correlationId: traceId,
      outcome,
      durationMs,
      message: name,
      payload: storedPayload(attributes, STORED_ATTRIBUTES),
      metadata: { service, spanId, parentSpanId },
    });
  }

  private normalizeLlm(input: {
    traceId: string;
    spanId: string;
    parentSpanId: string | undefined;
    name: string;
    service: string;
    attributes: Record<string, unknown>;
    outcome: "success" | "failure";
    durationMs: number;
    timestamp: number;
  }): NormalizedEvent {
    const operation = llmOperation(input.attributes, input.name);
    const workflow = stringAttr(input.attributes["traceloop.workflow.name"]);
    const agent =
      stringAttr(input.attributes["traceloop.span.kind"]) === "agent"
        ? stringAttr(input.attributes["traceloop.entity.name"])
        : null;
    const entityId = [input.service, workflow ?? agent].filter(Boolean).join("/");
    const payload = llmPayload(input.attributes);

    return buildNormalizedEvent({
      sourceEventId: `${input.traceId}:${input.spanId}`,
      source: this.source,
      eventType: `llm.${operation}`,
      timestamp: input.timestamp,
      entityType: "service",
      entityId,
      correlationId: input.traceId,
      outcome: input.outcome,
      durationMs: input.durationMs,
      message: input.name,
      payload,
      metadata: {
        service: input.service,
        spanId: input.spanId,
        parentSpanId: input.parentSpanId,
        llm: true,
      },
    });
  }
}

/** Splits an OTLP/JSON trace export into single spans. */
export function splitOtlpTraces(body: unknown): OtlpSpan[] {
  return list(readPath(body, "resourceSpans")).flatMap((resourceSpans) =>
    list(readPath(resourceSpans, "scopeSpans")).flatMap((scopeSpans) =>
      list(readPath(scopeSpans, "spans")).map((span) => ({
        resource: readPath(resourceSpans, "resource"),
        span,
      })),
    ),
  );
}

/**
 * Root spans, error spans, and LLM calls.
 *
 * Successful child spans are dropped to keep volume down. Each LLM call is the
 * interesting event even when nested under a workflow, so those are kept.
 */
export function isKeptSpan(record: OtlpSpan): boolean {
  return !readString(record.span, "parentSpanId") || isErrorSpan(record.span) || isLlmSpan(record);
}

export function isLlmSpan({ span, resource }: OtlpSpan): boolean {
  const attributes = {
    ...readAttributes(readPath(resource, "attributes")),
    ...readAttributes(asRecord(span)?.attributes),
  };
  return hasLlmSignal(attributes);
}

export function isContentAttribute(key: string): boolean {
  const lower = key.toLowerCase();
  return CONTENT_ATTRIBUTE_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}.`) || lower.startsWith(prefix),
  );
}

function hasLlmSignal(attributes: Record<string, unknown>): boolean {
  const kind = stringAttr(attributes["traceloop.span.kind"]);
  if (kind === "llm" || kind === "tool") return true;
  if (stringAttr(attributes["llm.request.type"])) return true;
  return Object.keys(attributes).some(
    (key) => key.startsWith("gen_ai.") || key.startsWith("llm.usage."),
  );
}

function isErrorSpan(span: unknown): boolean {
  const code = readPath(span, "status", "code");
  if (code === 2 || code === "STATUS_CODE_ERROR") return true;
  return list(readPath(span, "events")).some((event) => readString(event, "name") === "exception");
}

function llmOperation(attributes: Record<string, unknown>, spanName: string): string {
  const raw = (
    stringAttr(attributes["gen_ai.operation.name"]) ??
    stringAttr(attributes["llm.request.type"]) ??
    stringAttr(attributes["traceloop.span.kind"]) ??
    ""
  ).toLowerCase();

  if (raw === "generate_content") return "chat";
  if (raw === "text_completion") return "completion";
  if (raw === "embeddings") return "embedding";
  if (raw === "execute_tool") return "tool";
  if (LLM_OPERATIONS.has(raw)) return raw;

  const name = spanName.toLowerCase();
  if (name.includes("embed")) return "embedding";
  if (name.includes("tool")) return "tool";
  if (name.includes("complet")) return "completion";
  return "chat";
}

function llmPayload(attributes: Record<string, unknown>): Record<string, unknown> {
  const payload = storedPayload(attributes, LLM_STORED_ATTRIBUTES);

  const inputTokens =
    tokenCount(payload["gen_ai.usage.input_tokens"]) ?? tokenCount(payload["gen_ai.usage.prompt_tokens"]);
  const outputTokens =
    tokenCount(payload["gen_ai.usage.output_tokens"]) ??
    tokenCount(payload["gen_ai.usage.completion_tokens"]);
  if (inputTokens !== undefined) payload["gen_ai.usage.input_tokens"] = inputTokens;
  if (outputTokens !== undefined) payload["gen_ai.usage.output_tokens"] = outputTokens;

  if (payload["gen_ai.provider.name"] == null && payload["gen_ai.system"] != null) {
    payload["gen_ai.provider.name"] = payload["gen_ai.system"];
  }

  if (payload["gen_ai.response.finish_reason"] == null) {
    const reasons = payload["gen_ai.response.finish_reasons"];
    const first = Array.isArray(reasons) ? reasons[0] : reasons;
    if (typeof first === "string" && first.length > 0) {
      payload["gen_ai.response.finish_reason"] = first;
    }
  }

  // Allow-list is the privacy boundary. `redactSensitive` would also match
  // `*_tokens`, which are the cost drivers this adapter exists to store.
  return payload;
}

function storedPayload(
  attributes: Record<string, unknown>,
  allow: ReadonlySet<string>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(attributes).filter(([key]) => allow.has(key) && !isContentAttribute(key)),
  );
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** uint64 nanoseconds do not fit a `number`; OTLP/JSON sends them as strings. */
function readNanos(value: unknown): bigint | null {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && /^[1-9]\d{0,19}$/.test(text) ? BigInt(text) : null;
}

/**
 * Duration from nanosecond timestamps without first coercing the absolute
 * instants to `number` — those are ~1e18 and do not fit a JS number exactly.
 */
export function durationMsFromNanos(start: bigint, end: bigint): number {
  const delta = end - start;
  return Number(delta / 1_000_000n) + Number(delta % 1_000_000n) / 1e6;
}

/** `[{ key, value: { stringValue | intValue | ... } }]` to a flat object. */
function readAttributes(attributes: unknown): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const attribute of list(attributes)) {
    const key = readString(attribute, "key");
    const decoded = decodeAttributeValue(asRecord(readPath(attribute, "value")));
    if (key && decoded !== undefined) output[key] = decoded;
  }
  return output;
}

function decodeAttributeValue(value: Record<string, unknown> | null): unknown {
  if (value === null) return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.intValue !== undefined) return coerceInt(value.intValue);
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.doubleValue !== undefined) return value.doubleValue;
  const array = asRecord(value.arrayValue);
  if (array && Array.isArray(array.values)) {
    return array.values
      .map((member) => decodeAttributeValue(asRecord(member)))
      .filter((member) => member !== undefined);
  }
  return undefined;
}

function coerceInt(value: unknown): number | string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : value;
  }
  return undefined;
}

function tokenCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function stringAttr(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
