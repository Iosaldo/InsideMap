import { z } from "zod";

import { AppError } from "../../common/errors/app-error";

/**
 * The time window every read endpoint is scoped to.
 *
 * Bounded on purpose. The analytics path loads the window's events and
 * aggregates them in process — one implementation shared by the Postgres and
 * in-memory drivers, rather than a set of hand-written aggregate queries per
 * driver that could disagree with each other and with the detectors.
 *
 * That trade is only sound while the window is bounded, so it is: 30 days,
 * rejected rather than clamped. Silently narrowing a caller's range would answer
 * a question they did not ask and label it as the one they did.
 */
export const MAX_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface TimeWindow {
  from: number;
  to: number;
  /** The window of equal length immediately before `from`, for deltas. */
  previousFrom: number;
}

export const windowSchema = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
});

export function resolveWindow(
  raw: { from?: number; to?: number },
  now: number,
): TimeWindow {
  const to = raw.to ?? now;
  const from = raw.from ?? to - DEFAULT_WINDOW_MS;

  if (from >= to) {
    throw AppError.validation("Invalid time window", "`from` must be earlier than `to`.");
  }

  if (to - from > MAX_WINDOW_MS) {
    throw AppError.validation(
      "Time window too large",
      `The maximum window is 30 days; ${Math.round((to - from) / 86_400_000)} were requested.`,
    );
  }

  return { from, to, previousFrom: from - (to - from) };
}

/** Parses a query object against a schema, reporting failures as 400s. */
export function parseQuery<T extends z.ZodTypeAny>(
  schema: T,
  raw: Record<string, string>,
): z.infer<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw AppError.validation(
      "Invalid query parameters",
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return parsed.data;
}

/**
 * Comma-separated repeatable query parameters.
 *
 * The console holds these filters as arrays; the wire carries them as one
 * comma-joined string. An empty value is rejected rather than read as "no
 * filter", because `?severities=` almost always means a client built the string
 * wrong, and answering it with every row hides the bug.
 */
export const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((raw) =>
      raw === undefined
        ? undefined
        : raw.split(",").map((part) => part.trim()).filter((part) => part.length > 0),
    )
    .pipe(z.array(z.enum(values as unknown as [T, ...T[]])).nonempty().optional());

/** Same, without an enum to validate against — free-form ids and types. */
export const csvFree = z
  .string()
  .optional()
  .transform((raw) =>
    raw === undefined
      ? undefined
      : raw.split(",").map((part) => part.trim()).filter((part) => part.length > 0),
  )
  .pipe(z.array(z.string().min(1).max(200)).nonempty().optional());
