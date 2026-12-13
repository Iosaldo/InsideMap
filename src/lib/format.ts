import type { MetricUnit, Money } from "@/types/common";

/**
 * All formatting is pinned to en-GB with an explicit UTC timezone.
 *
 * This is not cosmetic: the app renders the same values on the server and on the
 * client, and any locale or timezone drift between the two produces a hydration
 * mismatch on every timestamp in the product.
 */
const LOCALE = "en-GB";
const TZ = "UTC";

const compactNumber = new Intl.NumberFormat(LOCALE, {
  notation: "compact",
  maximumFractionDigits: 1,
});

/**
 * What an unavailable measurement looks like.
 *
 * The numeric formatters accept null and undefined and render this, so a value
 * the platform could not observe reaches the screen as visibly absent. The
 * alternative — coercing to 0 at the call site — is how "we have no data" turns
 * into "the value is zero", which for an error rate or a health score is a
 * different and confident claim.
 */
export const UNKNOWN_DISPLAY = "—";

/** Numeric input that may legitimately be unavailable. */
export type Measurable = number | null | undefined;

function isUnavailable(value: Measurable): value is null | undefined {
  return value === null || value === undefined;
}

const plainNumber = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const preciseNumber = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export function formatNumber(value: Measurable, opts?: { compact?: boolean; decimals?: number }) {
  if (isUnavailable(value) || !Number.isFinite(value)) return UNKNOWN_DISPLAY;
  if (opts?.compact && Math.abs(value) >= 10_000) return compactNumber.format(value);
  if (opts?.decimals != null) {
    return new Intl.NumberFormat(LOCALE, {
      minimumFractionDigits: opts.decimals,
      maximumFractionDigits: opts.decimals,
    }).format(value);
  }
  return Math.abs(value) < 10 && !Number.isInteger(value)
    ? preciseNumber.format(value)
    : plainNumber.format(value);
}

export function formatCurrency(money: Money, opts?: { compact?: boolean }) {
  return new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency: money.currency,
    notation: opts?.compact && Math.abs(money.amount) >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: opts?.compact && Math.abs(money.amount) >= 10_000 ? 1 : 0,
  }).format(money.amount);
}

export function formatPercent(value: Measurable, opts?: { decimals?: number; signed?: boolean }) {
  if (isUnavailable(value) || !Number.isFinite(value)) return UNKNOWN_DISPLAY;
  const decimals = opts?.decimals ?? 1;
  const formatted = new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    signDisplay: opts?.signed ? "exceptZero" : "auto",
  }).format(value);
  return `${formatted}%`;
}

export function formatDuration(ms: Measurable) {
  if (isUnavailable(ms) || !Number.isFinite(ms)) return UNKNOWN_DISPLAY;
  if (ms < 1) return `${(ms * 1000).toFixed(0)}µs`;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  if (ms < 3_600_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return s ? `${m}m ${s}s` : `${m}m`;
  }
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function formatMinutes(minutes: Measurable) {
  if (isUnavailable(minutes)) return UNKNOWN_DISPLAY;
  return formatDuration(minutes * 60_000);
}

export function formatMetric(value: Measurable, unit: MetricUnit, currency: Money["currency"] = "EUR") {
  if (isUnavailable(value)) return UNKNOWN_DISPLAY;
  switch (unit) {
    case "ms":
      return formatDuration(value);
    case "percent":
      return formatPercent(value);
    case "ratio":
      return `${formatNumber(value, { decimals: 2 })}×`;
    case "currency":
      return formatCurrency({ amount: value, currency }, { compact: true });
    case "per-minute":
      return `${formatNumber(value, { compact: true })}/min`;
    case "score":
      return formatNumber(value, { decimals: 0 });
    case "bytes":
      return formatBytes(value);
    case "count":
    default:
      return formatNumber(value, { compact: true });
  }
}

export function formatBytes(bytes: Measurable) {
  if (isUnavailable(bytes)) return UNKNOWN_DISPLAY;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const timeFormatter = new Intl.DateTimeFormat(LOCALE, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: TZ,
});

const timeWithSecondsFormatter = new Intl.DateTimeFormat(LOCALE, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: TZ,
});

const dateFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: TZ,
});

const shortDateFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "2-digit",
  month: "short",
  timeZone: TZ,
});

export function formatTime(ts: number) {
  return timeFormatter.format(ts);
}

/** `14:32:42.481` — the precision an operator needs when correlating events. */
export function formatPreciseTime(ts: number) {
  const ms = String(Math.floor(ts) % 1000).padStart(3, "0");
  return `${timeWithSecondsFormatter.format(ts)}.${ms}`;
}

export function formatDate(ts: number) {
  return dateFormatter.format(ts);
}

export function formatShortDate(ts: number) {
  return shortDateFormatter.format(ts);
}

export function formatDateTime(ts: number) {
  return `${dateFormatter.format(ts)}, ${timeFormatter.format(ts)}`;
}

/** Chain-panel timestamps. Client-only; Europe/Lisbon as specified for this surface. */
const LISBON_TZ = "Europe/Lisbon";
const lisbonDateTimeFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: LISBON_TZ,
});

export function formatLisbonDateTime(ts: Measurable) {
  if (isUnavailable(ts) || !Number.isFinite(ts)) return UNKNOWN_DISPLAY;
  return lisbonDateTimeFormatter.format(ts);
}

/**
 * Relative time against an explicit reference clock. The reference is always
 * passed in rather than read from `Date.now()` so server and client agree.
 */
export function formatRelative(ts: number, now: number) {
  const diff = now - ts;
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? "ago" : "from now";

  if (abs < 45_000) return diff >= 0 ? "just now" : "in a moment";
  if (abs < 3_600_000) return `${Math.round(abs / 60_000)}m ${suffix}`;
  if (abs < 86_400_000) return `${Math.round(abs / 3_600_000)}h ${suffix}`;
  if (abs < 2_592_000_000) return `${Math.round(abs / 86_400_000)}d ${suffix}`;
  return formatDate(ts);
}

export function formatSignedPercent(fraction: Measurable, decimals = 1) {
  if (isUnavailable(fraction)) return UNKNOWN_DISPLAY;
  return formatPercent(fraction * 100, { decimals, signed: true });
}

export function formatRange(range: [number, number], suffix = "%") {
  return `${formatNumber(range[0], { decimals: 0 })}–${formatNumber(range[1], { decimals: 0 })}${suffix}`;
}

export function titleCase(value: string) {
  return value
    .split(/[-_\s]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function truncateMiddle(value: string, max = 24) {
  if (value.length <= max) return value;
  const half = Math.floor((max - 1) / 2);
  return `${value.slice(0, half)}…${value.slice(-half)}`;
}
