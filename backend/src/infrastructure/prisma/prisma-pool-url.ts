/**
 * Prisma connection-pool query string for a long-running Nest process.
 *
 * `connection_limit=1` is a serverless recipe (one client per lambda). This API
 * is a single process that serves many requests, so that value becomes P2024
 * under concurrent logins. `pgbouncer=true` stays on for transaction poolers
 * (Supabase :6543) so Prisma does not use named prepared statements.
 *
 * Never log the returned URL — it carries the password.
 */

export function applyPrismaPool(
  rawUrl: string,
  poolSize: number,
  timeoutSeconds: number,
): { url: string; pgbouncer: boolean; poolSize: number; timeoutSeconds: number } {
  const parsed = new URL(rawUrl);
  const port = parsed.port || "5432";
  const already = parsed.searchParams.get("pgbouncer") === "true";
  const pgbouncer = already || port === "6543";

  parsed.searchParams.delete("connection_limit");
  parsed.searchParams.set("connection_limit", String(poolSize));
  parsed.searchParams.set("pool_timeout", String(timeoutSeconds));
  if (pgbouncer) parsed.searchParams.set("pgbouncer", "true");

  return { url: parsed.toString(), pgbouncer, poolSize, timeoutSeconds };
}
