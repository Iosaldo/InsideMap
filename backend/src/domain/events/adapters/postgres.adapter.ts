import { coerceTimestamp, readString } from "../payload";
import {
  buildNormalizedEvent,
  inferOutcome,
  NormalizationError,
  type RawEventInput,
  type SourceAdapter,
} from "./source-adapter";
import type { NormalizedEvent } from "../canonical-event";
import { parseTableMapping, type PostgresTableMapping } from "./postgres.mapping";

/**
 * Rows pulled from a customer PostgreSQL table.
 *
 * The connector already chose columns; this adapter stamps them into the
 * canonical envelope. Identity is `table` plus entity id plus watermark, so a
 * later poll of the same row is idempotent.
 */
export class PostgresAdapter implements SourceAdapter {
  readonly source = "postgres";

  normalize({ body }: RawEventInput): NormalizedEvent {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new NormalizationError("PostgreSQL events must be an object", "postgres.invalid_body");
    }

    const envelope = body as Record<string, unknown>;
    const table = typeof envelope.table === "string" ? envelope.table : null;
    const row = envelope.row;
    if (!table || typeof row !== "object" || row === null || Array.isArray(row)) {
      throw new NormalizationError(
        "PostgreSQL events require `table` and `row`",
        "postgres.missing_row",
      );
    }

    const mapping = parseTableMappingSafe(envelope.mapping);
    const record = row as Record<string, unknown>;
    const entityId = stringifyCell(record[mapping.entityIdColumn]);
    const watermark = stringifyCell(record[mapping.watermarkColumn]);
    const occurred = coerceTimestamp(record[mapping.occurredAtColumn]) ?? Date.now();

    const eventType =
      mapping.eventTypeMode === "column"
        ? (readString(record, mapping.eventTypeValue) ?? `${table}.changed`)
        : mapping.eventTypeValue;

    const payload: Record<string, unknown> = {};
    for (const column of mapping.payloadColumns) {
      if (column in record) payload[column] = record[column];
    }

    const outcomeToken =
      mapping.outcomeColumn != null ? stringifyCell(record[mapping.outcomeColumn]) : null;

    return buildNormalizedEvent({
      sourceEventId: `${table}:${entityId ?? ""}:${watermark ?? ""}`,
      source: this.source,
      eventType,
      timestamp: occurred,
      entityType: table,
      entityId,
      outcome: inferOutcome([outcomeToken], "success"),
      message: `${table} ${eventType}`,
      payload,
      metadata: { table, watermarkColumn: mapping.watermarkColumn },
    });
  }
}

function parseTableMappingSafe(raw: unknown): PostgresTableMapping {
  try {
    return parseTableMapping(raw);
  } catch {
    throw new NormalizationError("PostgreSQL events require a table mapping", "postgres.missing_mapping");
  }
}

function stringifyCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}
