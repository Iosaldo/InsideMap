/**
 * Safe accessors for untrusted payloads.
 *
 * Adapter input is attacker-controlled. Every read from it goes through these
 * helpers so that a hostile or merely malformed body produces a typed absence
 * rather than an exception thrown from somewhere deep in a mapping expression.
 */

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Reads a nested value by path, e.g. `readPath(body, "data", "object", "id")`.
 * Returns `undefined` at the first step that is not a traversable object.
 */
export function readPath(source: unknown, ...path: readonly string[]): unknown {
  let cursor: unknown = source;
  for (const segment of path) {
    const record = asRecord(cursor);
    if (record === null) return undefined;
    cursor = record[segment];
  }
  return cursor;
}

/** Non-empty string, trimmed. Anything else — including a number — is absent. */
export function readString(source: unknown, ...path: readonly string[]): string | null {
  const value = readPath(source, ...path);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Finite number. Rejects NaN and infinities, which JSON can smuggle in as strings. */
export function readNumber(source: unknown, ...path: readonly string[]): number | null {
  const value = readPath(source, ...path);
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

export function readBoolean(source: unknown, ...path: readonly string[]): boolean | null {
  const value = readPath(source, ...path);
  return typeof value === "boolean" ? value : null;
}

/**
 * Reads an identifier that may arrive as either a string or a number.
 *
 * Providers are inconsistent about this — GitHub sends numeric ids, Stripe sends
 * prefixed strings, and the same provider may switch representations between API
 * versions. Identifiers are always stored as strings so that the idempotency key
 * does not change meaning when a payload is re-serialised.
 */
export function readIdentifier(source: unknown, ...path: readonly string[]): string | null {
  const value = readPath(source, ...path);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

/**
 * Anything below this, read as milliseconds, would land before 1973 — and no
 * operational event stream is backfilling the Nixon administration. Values under
 * the threshold are therefore far more plausibly second-precision timestamps,
 * which is what Stripe, Slack and most Unix-native producers emit.
 */
const SECONDS_THRESHOLD = 1e11;

/**
 * Coerces a source timestamp to epoch milliseconds.
 *
 * Sources disagree: Stripe sends integer seconds, GitHub sends ISO-8601, Slack
 * sends a seconds-with-fraction string. Getting this wrong does not throw — it
 * silently places events fifty years from now and poisons every time-window
 * calculation downstream — so the ambiguity is resolved explicitly here rather
 * than by whichever adapter happens to be reading.
 */
export function coerceTimestamp(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round(value < SECONDS_THRESHOLD ? value * 1000 : value);
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;

    // Numeric strings ("1738000000", "1738000000.123456") are Unix time, not
    // dates. Date.parse would either reject them or, worse, read a bare year.
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return coerceTimestamp(Number(trimmed));
    }

    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
}

/**
 * Recursively strips values that must never reach storage or logs.
 *
 * Redaction happens at normalization, before the payload is persisted, so that
 * a secret which arrived in a webhook body is never written down in the first
 * place. Removing it later would still leave it in the write-ahead log.
 */
/**
 * How a payload field may be stored.
 *
 * `SECRET` is never written. `SENSITIVE` (email, address, phone, Stripe billing
 * details) is dropped unless an adapter explicitly retains it. `PUBLIC`,
 * `INTERNAL` and `CONFIDENTIAL` are kept; a fuller per-field taxonomy is a
 * later cut.
 */
export type PayloadClass = "PUBLIC" | "INTERNAL" | "CONFIDENTIAL" | "SENSITIVE" | "SECRET";

const SECRET_KEY_PATTERN =
  /(password|secret|token|api[-_]?key|authorization|credential|private[-_]?key|card[-_]?number|cvv|ssn)/i;

const SENSITIVE_KEY_PATTERN =
  /^(e[-_]?mail|.*_email|phone|tel|mobile|address|line[12]|postal[_-]?code|zip(code)?|billing_details|shipping|customer_details)$/i;

export const REDACTION_PLACEHOLDER = "[redacted]";

/** Guards against hostile deeply-nested input exhausting the stack. */
const MAX_REDACTION_DEPTH = 24;

/**
 * Recursively strips values that must never reach storage or logs.
 *
 * Secret-bearing keys are always removed. Identity fields (email, address,
 * phone, Stripe billing/shipping) are removed unless `retainSensitive` is set.
 * Redaction happens at normalization, before the payload is persisted, so that
 * a secret which arrived in a webhook body is never written down in the first
 * place.
 */
export function redactSensitive(
  value: unknown,
  depth = 0,
  options: { retainSensitive?: boolean } = {},
): unknown {
  if (depth >= MAX_REDACTION_DEPTH) return REDACTION_PLACEHOLDER;

  if (Array.isArray(value)) {
    return value.map((member) => redactSensitive(member, depth + 1, options));
  }

  const record = asRecord(value);
  if (record === null) return value;

  const output: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(record)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      output[key] = REDACTION_PLACEHOLDER;
      continue;
    }
    if (!options.retainSensitive && SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = REDACTION_PLACEHOLDER;
      continue;
    }
    output[key] = redactSensitive(member, depth + 1, options);
  }
  return output;
}

/**
 * Drops Slack message bodies from a stored payload.
 *
 * `event.text` is SENSITIVE and off by default — the operational event is the
 * channel, timestamp and type, not the words people typed.
 */
export function omitSlackMessageText(value: unknown): unknown {
  const record = asRecord(value);
  if (record === null) return value;

  const event = asRecord(record.event);
  if (event === null || !("text" in event)) return value;

  return { ...record, event: { ...event, text: REDACTION_PLACEHOLDER } };
}
