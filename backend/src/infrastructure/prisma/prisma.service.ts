import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";

import { AppConfigService } from "../../config/config.service";
import { applyPrismaPool } from "./prisma-pool-url";
import { enableRls } from "./rls-context";

/**
 * The Prisma client, owned by Nest's lifecycle.
 *
 * Connecting on module init rather than lazily on first query means a bad
 * `DATABASE_URL` surfaces at startup — where a deployment can be rolled back —
 * instead of as a 500 on whichever request happens to arrive first.
 *
 * Logs are emitted as events rather than printed by Prisma, so they go through
 * the application's logger and can be filtered. See `isExpectedIdempotencyClash`
 * for the one thing that is deliberately dropped.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: ReturnType<typeof applyPrismaPool> | null;

  constructor(config: AppConfigService) {
    const raw = config.get("DATABASE_URL") ?? "";
    const pool =
      raw.length > 0
        ? applyPrismaPool(raw, config.get("DATABASE_POOL_SIZE"), config.get("DATABASE_POOL_TIMEOUT_SECONDS"))
        : null;

    const logLevel = config.get("LOG_LEVEL");
    const queryEvents = logLevel === "trace" || logLevel === "debug";

    super({
      datasources: { db: { url: pool?.url ?? raw } },
      log: queryEvents
        ? [
            { emit: "event", level: "query" },
            { emit: "event", level: "warn" },
            { emit: "event", level: "error" },
          ]
        : [
            { emit: "event", level: "warn" },
            { emit: "event", level: "error" },
          ],
    });

    this.pool = pool;

    const client = this as unknown as {
      $on: (
        event: "warn" | "error" | "query",
        callback: (payload: Prisma.LogEvent | Prisma.QueryEvent) => void,
      ) => void;
    };

    client.$on("warn", (event) => this.logger.warn((event as Prisma.LogEvent).message));
    client.$on("error", (event) => {
      if (isExpectedIdempotencyClash((event as Prisma.LogEvent).message)) return;
      this.logger.error((event as Prisma.LogEvent).message);
    });
    if (queryEvents) {
      client.$on("query", (event) => {
        const query = event as Prisma.QueryEvent;
        if (logLevel === "trace") {
          this.logger.debug({ durationMs: query.duration, target: query.target }, query.query);
          return;
        }
        this.logger.debug({ kind: "sql", durationMs: query.duration, target: query.target }, "prisma query");
      });
    }
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.warnIfRlsBypassed();
    if (this.pool) {
      this.logger.log(
        `Connected to PostgreSQL (poolSize=${this.pool.poolSize}, poolTimeout=${this.pool.timeoutSeconds}s, pgbouncer=${this.pool.pgbouncer})`,
      );
      return;
    }
    this.logger.log("Connected to PostgreSQL");
  }

  private async warnIfRlsBypassed(): Promise<void> {
    const rows = await this.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    const role = rows[0];
    if (role?.rolsuper || role?.rolbypassrls) {
      this.logger.warn(
        "PostgreSQL role bypasses row-level security. Tenant policies do not apply until the API connects as a role without superuser or BYPASSRLS.",
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/** The client Nest injects: Prisma plus the row-level security transaction wrapper. */
export function createRlsPrisma(config: AppConfigService): PrismaService {
  const base = new PrismaService(config);
  const secured = enableRls(base) as PrismaService;
  secured.onModuleInit = () => base.onModuleInit();
  secured.onModuleDestroy = () => base.onModuleDestroy();
  return secured;
}

function isExpectedIdempotencyClash(message: string): boolean {
  return message.includes("organizationId") && message.includes("idempotencyKey");
}
