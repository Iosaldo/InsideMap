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

export class OtelAdapter implements SourceAdapter {
  readonly source = "otel";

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
        "otel.invalid_span",
      );
    }

    const resource = readAttributes(readPath(body, "resource", "attributes"));
    const service = String(resource["service.name"] ?? "unknown_service");
    const attributes = { ...resource, ...readAttributes(span?.attributes) };

    return buildNormalizedEvent({
      sourceEventId: `${traceId}:${spanId}`,
      source: this.source,
      // The prefix before the first dot becomes the process: one per service.
      eventType: `${service.replace(/\./g, "-")}.${name}`,
      timestamp: Number(end / 1_000_000n),
      entityType: "service",
      entityId: service,
      correlationId: traceId,
      outcome: isErrorSpan(span) ? "failure" : "success",
      durationMs: Number(end - start) / 1e6,
      message: name,
      payload: Object.fromEntries(
        Object.entries(attributes).filter(([key]) => STORED_ATTRIBUTES.has(key)),
      ),
      metadata: { service, spanId, parentSpanId: readString(span, "parentSpanId") ?? undefined },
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

/** Root spans and errors are kept; child spans that succeeded are dropped. */
export function isKeptSpan({ span }: OtlpSpan): boolean {
  return !readString(span, "parentSpanId") || isErrorSpan(span);
}

function isErrorSpan(span: unknown): boolean {
  const code = readPath(span, "status", "code");
  return code === 2 || code === "STATUS_CODE_ERROR";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** uint64 nanoseconds do not fit a `number`; OTLP/JSON sends them as strings. */
function readNanos(value: unknown): bigint | null {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && /^[1-9]\d{0,19}$/.test(text) ? BigInt(text) : null;
}

/** `[{ key, value: { stringValue | intValue | ... } }]` to a flat object. */
function readAttributes(attributes: unknown): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const attribute of list(attributes)) {
    const key = readString(attribute, "key");
    const value = asRecord(readPath(attribute, "value"));
    const scalar = value?.stringValue ?? value?.intValue ?? value?.boolValue ?? value?.doubleValue;
    if (key && scalar !== undefined) output[key] = scalar;
  }
  return output;
}
