/**
 * Rendering helpers for the deterministic responder.
 *
 * The product invariant "desconhecido não é zero" lives here: a missing,
 * null, NaN or explicitly-unknown value is never coerced to 0 (or to
 * "saudável"). Real zeros — an empty signal list, a measured 0% error rate —
 * still render as 0, because those are observations, not silence.
 */

const UNKNOWN_STRINGS = new Set(["unknown", "n/a", "na", "null", "undefined", "desconhecido"]);

export function isUnknownValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "number" && Number.isNaN(value)) return true;
  if (typeof value === "string" && UNKNOWN_STRINGS.has(value.trim().toLowerCase())) return true;
  return false;
}

/**
 * Formats a metric for pt-PT output. Returns the word "desconhecido" for
 * missing values — never "0", never an empty number.
 */
export function formatMetric(value: unknown, suffix = ""): string {
  if (isUnknownValue(value)) return "desconhecido";
  if (typeof value === "number") {
    const rendered = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
    return suffix ? `${rendered}${suffix}` : rendered;
  }
  if (typeof value === "boolean") return value ? "sim" : "não";
  return String(value);
}

export function formatUnknownReason(reason: unknown): string {
  if (reason === "no_events_observed") return "ainda não há eventos observados";
  if (reason === "collector_stopped_reporting") return "o coletor deixou de reportar";
  if (typeof reason === "string" && reason.trim().length > 0) return reason;
  return "não há observações suficientes";
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function toolErrorMessage(parsed: unknown): string | null {
  const record = asRecord(parsed);
  if (!record) return null;
  const error = record.error;
  return typeof error === "string" && error.trim().length > 0 ? error : null;
}

export function parseToolContent(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return { error: content };
  }
}
