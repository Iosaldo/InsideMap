import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";

import { AppConfigService } from "../../config/config.service";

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

  constructor(config: AppConfigService) {
    super({
      datasources: { db: { url: config.get("DATABASE_URL") ?? "" } },
      // Query logging is opt-in: query text can contain tenant data, so it is
      // never on by default.
      log:
        config.get("LOG_LEVEL") === "trace"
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

    // Typed loosely because the `$on` signature depends on the log configuration,
    // which is chosen at runtime here.
    const client = this as unknown as {
      $on: (event: "warn" | "error" | "query", callback: (payload: Prisma.LogEvent) => void) => void;
    };

    client.$on("warn", (event) => this.logger.warn(event.message));
    client.$on("error", (event) => {
      /**
       * Duplicate ingestion is normal traffic, not an incident.
       *
       * The event repository writes first and lets the unique index reject the
       * duplicate, which is what makes concurrent redelivery safe. Prisma still
       * reports each rejection as an error, so a webhook replayed a few hundred
       * times fills the log with failures for a system that is working exactly
       * as designed — and a log full of expected errors is a log nobody reads.
       */
      if (isExpectedIdempotencyClash(event.message)) return;
      this.logger.error(event.message);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log("Connected to PostgreSQL");
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/**
 * Recognises the unique violation the ingestion path handles on purpose.
 *
 * Deliberately narrow: it matches only the idempotency constraint, so a unique
 * violation anywhere else — a duplicate API key prefix, a second settings row
 * for one tenant — is still logged as the genuine problem it would be.
 */
function isExpectedIdempotencyClash(message: string): boolean {
  return message.includes("organizationId") && message.includes("idempotencyKey");
}
