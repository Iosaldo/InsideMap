import { AsyncLocalStorage } from "node:async_hooks";

import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Tenant scope for Postgres row-level security.
 *
 * Policies compare `organizationId` to these settings. An empty scope matches
 * nothing: a query that forgot to enter a scope returns no tenant rows.
 * `bypass` is only for work that cannot name one organization yet (a refresh
 * token lookup, a worker listing every tenant, a verified Stripe webhook).
 */
export interface RlsScope {
  organizationId: string;
  userId: string;
  bypass: boolean;
  /** Allows an audit row whose organization is still unknown, such as a failed sign-in. */
  auditUnscoped: boolean;
  /** Non-zero while a transaction is already applying this scope, so queries do not nest another. */
  depth: number;
}

const CLOSED: RlsScope = {
  organizationId: "",
  userId: "",
  bypass: false,
  auditUnscoped: false,
  depth: 0,
};

export const rlsStorage = new AsyncLocalStorage<RlsScope>();

export function currentRls(): RlsScope {
  return rlsStorage.getStore() ?? CLOSED;
}

export function runWithRls<T>(patch: Partial<Omit<RlsScope, "depth">>, fn: () => T): T {
  const current = rlsStorage.getStore() ?? CLOSED;
  const next: RlsScope = {
    organizationId: patch.organizationId ?? current.organizationId,
    userId: patch.userId ?? current.userId,
    bypass: patch.bypass ?? false,
    auditUnscoped: patch.auditUnscoped ?? false,
    depth: 0,
  };
  return rlsStorage.run(next, fn);
}

/**
 * Tenant scope for a background job that already knows the organization.
 *
 * Never sets `rls_bypass`. The event consumer uses this so a database role
 * without BYPASSRLS (`insidemap_app`) can still see that tenant's rows:
 * `enableRls` puts `app.organization_id` on the connection in the same
 * transaction as each query.
 */
export function runWithOrganizationRls<T>(organizationId: string, fn: () => T): T {
  if (!organizationId) {
    throw new Error("runWithOrganizationRls requires an organization id");
  }
  return runWithRls(
    { organizationId, userId: "", bypass: false, auditUnscoped: false },
    fn,
  );
}

type TxClient = Prisma.TransactionClient;

function configStatements(client: PrismaClient | TxClient, scope: RlsScope) {
  return [
    client.$executeRaw`SELECT set_config('app.organization_id', ${scope.organizationId}, true)`,
    client.$executeRaw`SELECT set_config('app.user_id', ${scope.userId}, true)`,
    client.$executeRaw`SELECT set_config('app.rls_bypass', ${scope.bypass ? "on" : "off"}, true)`,
    client.$executeRaw`SELECT set_config('app.rls_audit_unscoped', ${scope.auditUnscoped ? "on" : "off"}, true)`,
  ];
}

async function applyRls(tx: TxClient, scope: RlsScope): Promise<void> {
  for (const statement of configStatements(tx, scope)) {
    await statement;
  }
}

/**
 * Puts the current scope on the connection for the duration of one query.
 * Model operations and `$queryRaw` both come through here.
 */
async function bindOperation(
  client: PrismaClient,
  query: (args: unknown) => Promise<unknown>,
  args: unknown,
): Promise<unknown> {
  const scope = currentRls();
  if (scope.depth > 0) return query(args);

  const next: RlsScope = { ...scope, depth: 1 };
  return rlsStorage.run(next, async () => {
    const results = await client.$transaction([
      ...configStatements(client, scope),
      query(args) as Prisma.PrismaPromise<unknown>,
    ]);
    return results[results.length - 1];
  });
}

/**
 * Installs row-level security on a Prisma client.
 *
 * Every model query and raw query sets the tenant GUCs in the same transaction
 * as the statement. `$transaction` does it once for the whole batch, so a
 * multi-row write stays atomic and still fails closed.
 */
export function enableRls(base: PrismaClient): PrismaClient {
  const extended = base.$extends({
    name: "rls",
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          return bindOperation(base, query, args);
        },
      },
      $queryRaw({ query, args }) {
        return bindOperation(base, query, args);
      },
      $queryRawUnsafe({ query, args }) {
        return bindOperation(base, query, args);
      },
    },
  });

  const client = extended as unknown as PrismaClient;
  const original = client.$transaction.bind(client);

  client.$transaction = ((arg: unknown, options?: unknown) => {
    const scope = currentRls();
    if (scope.depth > 0) return original(arg as never, options as never);

    const next: RlsScope = { ...scope, depth: 1 };
    return rlsStorage.run(next, () => {
      if (typeof arg === "function") {
        return original(async (tx: TxClient) => {
          await applyRls(tx, scope);
          return (arg as (tx: TxClient) => Promise<unknown>)(tx);
        }, options as never);
      }
      const ops = Array.isArray(arg) ? arg : [arg];
      return original([...configStatements(client, scope), ...ops], options as never);
    });
  }) as PrismaClient["$transaction"];

  return client;
}
