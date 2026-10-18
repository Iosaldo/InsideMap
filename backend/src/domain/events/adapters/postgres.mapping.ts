import { z } from "zod";

/**
 * How a PostgreSQL table becomes an event. Non-secret; stored on
 * `IntegrationResource.metadata`.
 */
export const postgresTableMappingSchema = z.object({
  occurredAtColumn: z.string().trim().min(1).max(63),
  entityIdColumn: z.string().trim().min(1).max(63),
  eventTypeMode: z.enum(["static", "column"]),
  eventTypeValue: z.string().trim().min(1).max(128),
  watermarkColumn: z.string().trim().min(1).max(63),
  watermarkType: z.enum(["timestamp", "number", "text"]).default("timestamp"),
  payloadColumns: z.array(z.string().trim().min(1).max(63)).max(40).default([]),
  outcomeColumn: z.string().trim().min(1).max(63).nullable().optional(),
});

export type PostgresTableMapping = z.infer<typeof postgresTableMappingSchema>;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseTableMapping(raw: unknown): PostgresTableMapping {
  const result = postgresTableMappingSchema.safeParse(raw);
  if (!result.success) {
    throw new Error("That table mapping is incomplete.");
  }
  return result.data;
}

export function quoteIdent(name: string): string {
  if (!IDENT.test(name)) {
    throw new Error(`"${name}" is not a valid SQL identifier.`);
  }
  return `"${name}"`;
}

export function parseTableId(id: string): { schema: string; table: string } {
  const parts = id.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Tables are identified as schema.table.");
  }
  if (!IDENT.test(parts[0]) || !IDENT.test(parts[1])) {
    throw new Error("Tables are identified as schema.table.");
  }
  return { schema: parts[0], table: parts[1] };
}
