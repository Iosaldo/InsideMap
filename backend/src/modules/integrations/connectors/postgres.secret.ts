import { z } from "zod";

import { ConnectorError } from "./connector";

export const postgresSslSchema = z.enum(["require", "disable"]);

export const postgresConnectionSchema = z.object({
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65_535).default(5432),
  database: z.string().trim().min(1).max(63),
  user: z.string().trim().min(1).max(63),
  password: z.string().min(1).max(256),
  ssl: postgresSslSchema.default("require"),
});

export type PostgresConnectionSecret = z.infer<typeof postgresConnectionSchema>;

export function parsePostgresSecret(raw: string | null): PostgresConnectionSecret {
  if (!raw) {
    throw new ConnectorError("This integration has no stored connection.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConnectorError("The stored connection is not valid. Update it and try again.");
  }

  const result = postgresConnectionSchema.safeParse(parsed);
  if (!result.success) {
    throw new ConnectorError("The stored connection is not valid. Update it and try again.");
  }
  return result.data;
}

export function serializePostgresSecret(secret: PostgresConnectionSecret): string {
  return JSON.stringify(postgresConnectionSchema.parse(secret));
}

export function connectionExternalId(secret: PostgresConnectionSecret): string {
  return `${secret.host}:${secret.port}/${secret.database}`;
}
