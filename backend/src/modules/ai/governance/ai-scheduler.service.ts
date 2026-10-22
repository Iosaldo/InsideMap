import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import {
  ACCOUNT_REPOSITORY,
  CLOCK,
  PROCESS_REPOSITORY,
  type AccountRepository,
  type Clock,
  type ProcessRepository,
} from "../../../ports";
import { MlService } from "../ml/ml.service";
import { RagService } from "../rag/rag.service";
import { AiAuditService } from "./ai-audit.service";

export interface SchedulerTickResult {
  skipped: boolean;
  reason?: string;
  organizations: number;
  mlRefreshes: number;
  mlFailures: number;
  staleRagDocuments: number;
  purgedInteractions: number;
}

/**
 * Periodic refresh of the predictive layer and housekeeping of AI traces.
 *
 * Off by default (`AI_SCHEDULER_ENABLED=false`). The worker entrypoint is
 * the only process that runs the loop; the API process constructs the
 * service but never calls `run()`. Tick is a public method so tests drive
 * it without sleeping.
 *
 * RAG documents cannot be re-embedded automatically: the source text is
 * not stored, only the chunks. Stale rows (embedding model ≠ current) are
 * counted so an operator knows a reindex is due.
 */
@Injectable()
export class AiSchedulerService {
  private readonly logger = new Logger(AiSchedulerService.name);
  private running = false;

  constructor(
    private readonly config: AppConfigService,
    private readonly ml: MlService,
    private readonly rag: RagService,
    private readonly audit: AiAuditService,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(PROCESS_REPOSITORY) private readonly processes: ProcessRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  isEnabled(): boolean {
    return this.config.get("AI_SCHEDULER_ENABLED");
  }

  async tick(): Promise<SchedulerTickResult> {
    if (!this.isEnabled()) {
      return {
        skipped: true,
        reason: "AI_SCHEDULER_ENABLED is false",
        organizations: 0,
        mlRefreshes: 0,
        mlFailures: 0,
        staleRagDocuments: 0,
        purgedInteractions: 0,
      };
    }

    const organizationIds = await this.accounts.listOrganizationIds();
    const result: SchedulerTickResult = {
      skipped: false,
      organizations: organizationIds.length,
      mlRefreshes: 0,
      mlFailures: 0,
      staleRagDocuments: 0,
      purgedInteractions: 0,
    };

    const now = this.clock.now();
    const mlOn = this.ml.isEnabled();
    const ragOn = this.rag.isEnabled();
    const embeddingModel = this.config.get("EMBEDDING_MODEL");

    for (const organizationId of organizationIds) {
      if (mlOn) {
        result.mlRefreshes += await this.refreshOrgMl(organizationId, now, result);
      }
      if (ragOn) {
        const documents = await this.rag.list(organizationId, 200);
        result.staleRagDocuments += documents.filter(
          (document) => document.status === "ready" && document.embeddingModel !== embeddingModel,
        ).length;
      }
    }

    result.purgedInteractions = await this.audit.purgeExpired();
    return result;
  }

  async run(signal?: AbortSignal): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.logger.log(
      this.isEnabled()
        ? "AI scheduler started"
        : "AI scheduler idle (AI_SCHEDULER_ENABLED=false)",
    );

    try {
      const interval = this.config.get("AI_SCHEDULER_INTERVAL_MS");
      let last = 0;
      while (!signal?.aborted) {
        if (!this.isEnabled()) {
          await delay(Math.min(interval, 15_000), signal);
          continue;
        }
        const now = Date.now();
        if (now - last >= interval) {
          last = now;
          try {
            const result = await this.tick();
            this.logger.log(result, "AI scheduler tick");
          } catch (error) {
            this.logger.error({ err: error }, "AI scheduler tick failed");
          }
        }
        await delay(1_000, signal);
      }
    } finally {
      this.running = false;
      this.logger.log("AI scheduler stopped");
    }
  }

  private async refreshOrgMl(
    organizationId: string,
    now: number,
    result: SchedulerTickResult,
  ): Promise<number> {
    let refreshed = 0;
    refreshed += await this.tryRefresh("anomalies", () => this.ml.refreshAnomalies(organizationId, 60, { now }), result);
    refreshed += await this.tryRefresh("forecast", () => this.ml.refreshForecast(organizationId, 60, 12, { now }), result);

    const processes = await this.processes.list(organizationId);
    for (const process of processes) {
      refreshed += await this.tryRefresh(
        `sla-risk:${process.id}`,
        () => this.ml.refreshSlaRisk(organizationId, process.id, { now }),
        result,
      );
      refreshed += await this.tryRefresh(
        `conformance:${process.id}`,
        () => this.ml.refreshConformance(organizationId, process.id, { now }),
        result,
      );
    }
    return refreshed;
  }

  private async tryRefresh(
    label: string,
    run: () => Promise<unknown>,
    result: SchedulerTickResult,
  ): Promise<number> {
    try {
      await run();
      return 1;
    } catch (error) {
      result.mlFailures += 1;
      this.logger.warn(
        `Scheduled ML refresh ${label} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 0;
    }
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
