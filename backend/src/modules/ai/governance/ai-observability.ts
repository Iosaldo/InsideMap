import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import { assertLocalObservabilityUrl } from "./runtime-policy";

export interface AiTraceEvent {
  name: string;
  organizationId: string;
  model?: string | null;
  inputPreview: string;
  outputPreview?: string;
  toolsCalled?: readonly string[];
  latencyMs: number;
  outcome: string;
  metadata?: Record<string, string>;
}

interface StoredTrace extends AiTraceEvent {
  id: string;
  recordedAt: number;
}

/**
 * Local trace buffer plus an optional Langfuse-compatible ingest exporter.
 *
 * Traces always stay in-process so `/ai/health` and tests can inspect them
 * without a sidecar. When `LANGFUSE_ENABLED=true` the same payload is POSTed
 * to a self-hosted Langfuse (`/api/public/ingestion`). Cloud Langfuse hosts
 * are refused — the same rule as the LLM runtime.
 */
@Injectable()
export class AiObservability {
  private readonly logger = new Logger(AiObservability.name);
  private readonly traces: StoredTrace[] = [];
  private static readonly MAX_TRACES = 1_000;

  constructor(private readonly config: AppConfigService) {}

  isExportEnabled(): boolean {
    return this.config.get("LANGFUSE_ENABLED");
  }

  recent(limit = 20): StoredTrace[] {
    return this.traces.slice(-limit);
  }

  async record(event: AiTraceEvent): Promise<void> {
    const stored: StoredTrace = {
      ...event,
      id: `trace_${this.traces.length + 1}_${event.organizationId}`,
      recordedAt: Date.now(),
    };
    this.traces.push(stored);
    if (this.traces.length > AiObservability.MAX_TRACES) {
      this.traces.splice(0, this.traces.length - AiObservability.MAX_TRACES);
    }

    if (!this.isExportEnabled()) return;

    const baseUrl = this.config.get("LANGFUSE_BASE_URL");
    try {
      assertLocalObservabilityUrl(baseUrl);
    } catch (error) {
      this.logger.warn(
        `Langfuse export skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const publicKey = this.config.get("LANGFUSE_PUBLIC_KEY");
    const secretKey = this.config.get("LANGFUSE_SECRET_KEY");
    const auth = Buffer.from(`${publicKey}:${secretKey}`).toString("base64");

    try {
      const response = await fetch(`${stripTrailingSlash(baseUrl)}/api/public/ingestion`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${auth}`,
        },
        body: JSON.stringify({
          batch: [
            {
              type: "trace-create",
              timestamp: new Date(stored.recordedAt).toISOString(),
              body: {
                id: stored.id,
                name: stored.name,
                userId: stored.organizationId,
                metadata: {
                  model: stored.model ?? "",
                  outcome: stored.outcome,
                  tools: (stored.toolsCalled ?? []).join(","),
                  ...(stored.metadata ?? {}),
                },
                input: stored.inputPreview,
                output: stored.outputPreview ?? "",
              },
            },
          ],
        }),
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) {
        this.logger.warn(`Langfuse ingest returned HTTP ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(`Langfuse ingest failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}
