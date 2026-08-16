import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";

import { AppConfigService } from "../../config/config.service";

/**
 * The Prisma client, owned by Nest's lifecycle.
 *
 * Connecting on module init rather than lazily on first query means a bad
 * `DATABASE_URL` surfaces at startup — where a deployment can be rolled back —
 * instead of as a 500 on whichever request happens to arrive first.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: AppConfigService) {
    super({
      datasources: { db: { url: config.get("DATABASE_URL") ?? "" } },
      // Query logging is opt-in: query text can contain tenant data, so it is
      // never on by default.
      log: config.get("LOG_LEVEL") === "trace" ? ["query", "warn", "error"] : ["warn", "error"],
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
