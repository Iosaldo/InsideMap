import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Stable, dependency-free id for client-only constructs (draft scenarios etc.). */
let localIdCounter = 0;
export function localId(prefix: string) {
  localIdCounter += 1;
  return `${prefix}_local_${localIdCounter}`;
}

export function groupBy<T, K extends string>(
  items: readonly T[],
  key: (item: T) => K,
): Record<K, T[]> {
  return items.reduce(
    (acc, item) => {
      const k = key(item);
      (acc[k] ??= []).push(item);
      return acc;
    },
    {} as Record<K, T[]>,
  );
}

export function sortBy<T>(
  items: readonly T[],
  selector: (item: T) => number | string,
  direction: "asc" | "desc" = "asc",
): T[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const av = selector(a);
    const bv = selector(b);
    if (av === bv) return 0;
    return av > bv ? factor : -factor;
  });
}

export function unique<T>(items: readonly T[]): T[] {
  return Array.from(new Set(items));
}

export function sum(values: readonly number[]) {
  return values.reduce((a, b) => a + b, 0);
}

export function average(values: readonly number[]) {
  return values.length === 0 ? 0 : sum(values) / values.length;
}

/** Case-insensitive substring match across a set of fields. */
export function matchesSearch(
  query: string | undefined,
  ...fields: Array<string | null | undefined>
) {
  if (!query) return true;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((field) => field?.toLowerCase().includes(q));
}

export async function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
