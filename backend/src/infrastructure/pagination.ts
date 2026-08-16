/**
 * Cursor pagination.
 *
 * Offset pagination is wrong for an append-heavy event table: rows arriving
 * between two page fetches shift every subsequent offset, so a client reading
 * page 2 silently re-reads or skips events. The cursor encodes the position of
 * the last row seen, which is stable under concurrent writes.
 */

export interface Cursor {
  timestamp: number;
  id: string;
}

/** Base64url so the cursor survives a query string without escaping. */
export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.timestamp}:${cursor.id}`, "utf8").toString("base64url");
}

/**
 * Decodes a cursor, returning null for anything malformed.
 *
 * Cursors are client-supplied, so a bad one is a 400 rather than a crash — and
 * never an error message that reveals the encoding.
 */
export function decodeCursor(raw: string): Cursor | null {
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator <= 0) return null;

    const timestamp = Number(decoded.slice(0, separator));
    const id = decoded.slice(separator + 1);

    if (!Number.isSafeInteger(timestamp) || timestamp < 0 || id.length === 0) return null;
    return { timestamp, id };
  } catch {
    return null;
  }
}

/** Hard ceiling on page size, applied regardless of what the client requests. */
export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export function clampLimit(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(Math.trunc(requested), 1), MAX_PAGE_SIZE);
}
