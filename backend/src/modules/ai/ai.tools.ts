import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { z } from "zod";

import { AppError } from "../../common/errors/app-error";
import {
  EVENT_REPOSITORY,
  SIGNAL_REPOSITORY,
  type EventRepository,
  type MlPredictionKind,
  type MlPredictionRecord,
  type SignalRepository,
} from "../../ports";
import { OverviewService } from "../overview/overview.service";
import { ProcessesService } from "../processes/processes.service";
import type { TenantContext } from "../auth/tenant-context";
import type { ToolDefinition } from "./llm.client";
import { RagService } from "./rag/rag.service";
import { MlService } from "./ml/ml.service";

/**
 * Read-only tools the local AI assistant can call to answer questions about
 * InsideMap data.
 *
 * The rule shaping every entry below is the one the product itself is built on:
 * the model never *computes* numbers, it *fetches* them. Every tool wraps an
 * existing service method that is already the source of truth for the console,
 * so the figures the assistant quotes are the figures a user would see on the
 * dashboard — never a plausible-sounding invention.
 *
 * Three guardrails are enforced per invocation:
 *
 *   - Arguments are validated with Zod and the error message is returned to
 *     the model as the tool result, letting it correct and retry rather than
 *     silently failing.
 *   - The tenant id comes from the authenticated request, never from the
 *     model's arguments — a tool call that quoted another organization's id
 *     would be the entire multi-tenant isolation story collapsing.
 *   - Results are capped in size: the LLM's context window is finite, and a
 *     tool that returns 10 000 events would knock the real question out of
 *     the prompt.
 */

interface ToolInvocationContext {
  tenant: TenantContext;
  logger: Logger;
}

export interface ToolExecutionResult {
  /** JSON-stringified payload returned to the model as the `tool` message. */
  content: string;
  /** Human summary surfaced to the UI/trace; not sent to the model. */
  summary: string;
}

interface RegisteredTool {
  definition: ToolDefinition;
  execute: (args: unknown, context: ToolInvocationContext) => Promise<ToolExecutionResult>;
}

const listSignalsSchema = z.object({
  states: z
    .array(z.enum(["active", "acknowledged", "resolved", "muted"]))
    .optional()
    .describe("Filter by signal state. Defaults to active + acknowledged."),
  severities: z
    .array(z.enum(["low", "medium", "high", "critical"]))
    .optional()
    .describe("Filter by severity."),
  limit: z.number().int().min(1).max(50).default(20),
});

const getProcessSchema = z.object({
  idOrSlug: z.string().min(1).describe("Process id or slug, e.g. 'checkout'."),
});

const listEventsSchema = z.object({
  processId: z.string().min(1).optional(),
  windowMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 7)
    .default(60)
    .describe("How far back to look. Capped at 7 days."),
  limit: z.number().int().min(1).max(50).default(20),
});

const mlProcessSchema = z.object({
  processId: z.string().trim().min(1),
});

const searchKnowledgeBaseSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe("A natural-language query to retrieve relevant document chunks."),
  topK: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("How many chunks to return. Defaults to RAG_SEARCH_TOP_K."),
});

@Injectable()
export class AiToolsService {
  private readonly registry: Map<string, RegisteredTool>;

  constructor(
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    private readonly overview: OverviewService,
    private readonly processes: ProcessesService,
    // `@Optional()` lets the AI module load even when RAG is not registered
    // in the composition root, which would otherwise force Phase 2 to be
    // all-or-nothing for anyone wiring the application manually in tests.
    @Optional() private readonly rag?: RagService,
    // Same pattern for the Phase 3 predictive layer: the ML tools only
    // appear in the catalogue when ML_ENABLED is true, so a deployment that
    // never stood up the Python service never sees them.
    @Optional() private readonly ml?: MlService,
  ) {
    this.registry = this.buildRegistry();
  }

  /** Tool definitions handed to the LLM in `chat/completions` requests. */
  definitions(): ToolDefinition[] {
    return [...this.registry.values()].map((tool) => tool.definition);
  }

  /**
   * Executes a model-requested tool call.
   *
   * Validation and tenant scoping failures become structured tool results
   * returned to the model, not thrown errors — the agent loop can then feed
   * the diagnostic back and let the model self-correct, which is both a
   * better UX and the behaviour OpenAI's tool-calling contract expects.
   */
  async execute(
    name: string,
    rawArguments: string,
    context: ToolInvocationContext,
  ): Promise<ToolExecutionResult> {
    const tool = this.registry.get(name);
    if (!tool) {
      return errorResult(`Unknown tool: ${name}. Available tools: ${[...this.registry.keys()].join(", ")}.`);
    }

    let parsedArgs: unknown;
    try {
      parsedArgs = rawArguments.trim().length === 0 ? {} : JSON.parse(rawArguments);
    } catch (error) {
      return errorResult(
        `Arguments were not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      return await tool.execute(parsedArgs, context);
    } catch (error) {
      // Swallow and report. The alternative — propagating — would abort the
      // entire assistant turn because one tool misbehaved, and the model is
      // perfectly capable of recovering from "that call failed, try another".
      context.logger.warn(`Tool ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
      return errorResult(`Tool execution failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private buildRegistry(): Map<string, RegisteredTool> {
    const map = new Map<string, RegisteredTool>();

    map.set("getOperationalHealth", {
      definition: {
        type: "function",
        function: {
          name: "getOperationalHealth",
          description:
            "Returns the organization's current operational health score (0-100), its " +
            "status label, and the contributing dimensions (reliability, latency, active " +
            "signals) over the last 24 hours. Reports status 'unknown' with a reason when " +
            "there is not enough observed data to score.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      },
      execute: async (_args, { tenant }) => {
        const health = await this.overview.operationalHealth(tenant.organizationId);
        return jsonResult(health, `health=${health.status} score=${health.score ?? "unknown"}`);
      },
    });

    map.set("listSignals", {
      definition: {
        type: "function",
        function: {
          name: "listSignals",
          description:
            "Lists detected signals (anomalies, SLA risks, failure risks, etc.) for the " +
            "organization. Each item carries severity, state, confidence, affected process " +
            "and a human-readable summary. Prefer this over inventing numbers when the " +
            "user asks what is wrong, what is open, or what to look at.",
          parameters: {
            type: "object",
            properties: {
              states: {
                type: "array",
                items: { enum: ["active", "acknowledged", "resolved", "muted"] },
                description: "Filter by state. Defaults to active+acknowledged.",
              },
              severities: {
                type: "array",
                items: { enum: ["low", "medium", "high", "critical"] },
              },
              limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
            },
            additionalProperties: false,
          },
        },
      },
      execute: async (args, { tenant }) => {
        const parsed = listSignalsSchema.safeParse(args);
        if (!parsed.success) return errorResult(formatZodError(parsed.error));
        const { limit, severities, states } = parsed.data;
        const results = await this.signals.list(
          tenant.organizationId,
          {
            states: states ?? ["active", "acknowledged"],
            ...(severities ? { severities } : {}),
          },
          limit,
        );
        const summarised = results.map((signal) => ({
          id: signal.id,
          title: signal.title,
          summary: signal.summary,
          severity: signal.severity,
          state: signal.state,
          confidence: signal.confidence,
          processId: signal.processId,
          processName: signal.processName,
          detectedAt: new Date(signal.detectedAt).toISOString(),
        }));
        return jsonResult(
          { count: summarised.length, signals: summarised },
          `${summarised.length} signal(s)`,
        );
      },
    });

    map.set("listProcesses", {
      definition: {
        type: "function",
        function: {
          name: "listProcesses",
          description:
            "Lists the organization's processes with their current measured health, " +
            "throughput, error rate and 24h volume. Processes with no observed events " +
            "in the window are returned with status 'unknown' and null measurements — " +
            "never zero.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      },
      execute: async (_args, { tenant }) => {
        const summaries = await this.processes.list(tenant.organizationId);
        const trimmed = summaries.map((summary) => ({
          id: summary.id,
          name: summary.name,
          slug: summary.slug,
          domain: summary.domain,
          status: summary.status,
          unknownReason: summary.unknownReason,
          healthScore: summary.healthScore,
          throughputPerMin: summary.throughputPerMin,
          errorRatePct: summary.errorRatePct,
          volume24h: summary.volume24h,
          activeSignals: summary.activeSignals,
          lastEventAt: summary.lastEventAt ? new Date(summary.lastEventAt).toISOString() : null,
        }));
        return jsonResult(
          { count: trimmed.length, processes: trimmed },
          `${trimmed.length} process(es)`,
        );
      },
    });

    map.set("getProcessDetail", {
      definition: {
        type: "function",
        function: {
          name: "getProcessDetail",
          description:
            "Returns the full detail view of one process, including per-stage " +
            "measurements, latency/throughput/error series for the last 24 hours and " +
            "its declared dependencies. Use after 'listProcesses' when the user asks " +
            "'why' about a specific process.",
          parameters: {
            type: "object",
            properties: {
              idOrSlug: {
                type: "string",
                description: "The process id or slug (e.g. 'checkout').",
              },
            },
            required: ["idOrSlug"],
            additionalProperties: false,
          },
        },
      },
      execute: async (args, { tenant }) => {
        const parsed = getProcessSchema.safeParse(args);
        if (!parsed.success) return errorResult(formatZodError(parsed.error));
        const detail = await this.processes.detail(tenant.organizationId, parsed.data.idOrSlug);
        return jsonResult(
          {
            id: detail.id,
            name: detail.name,
            slug: detail.slug,
            status: detail.status,
            unknownReason: detail.unknownReason,
            healthScore: detail.healthScore,
            healthDelta: detail.healthDelta,
            throughputPerMin: detail.throughputPerMin,
            avgDurationMs: detail.avgDurationMs,
            p95DurationMs: detail.p95DurationMs,
            errorRatePct: detail.errorRatePct,
            slaCompliancePct: detail.slaCompliancePct,
            volume24h: detail.volume24h,
            slaTargetMs: detail.slaTargetMs,
            activeSignals: detail.activeSignals,
            stages: detail.stages,
            dependencies: detail.dependencies,
          },
          `process=${detail.name} status=${detail.status}`,
        );
      },
    });

    map.set("getEventVolume", {
      definition: {
        type: "function",
        function: {
          name: "getEventVolume",
          description:
            "Returns hourly event volume buckets for the last 24 hours. Each bucket " +
            "has total, failures and degraded counts. Hours with no observations are " +
            "omitted (not reported as zero) so that gaps in collection stay visible.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      },
      execute: async (_args, { tenant }) => {
        const buckets = await this.overview.eventVolume(tenant.organizationId);
        return jsonResult(
          {
            buckets: buckets.map((bucket) => ({
              hourStart: new Date(bucket.t).toISOString(),
              total: bucket.total,
              failures: bucket.failures,
              degraded: bucket.degraded,
            })),
          },
          `${buckets.length} hourly bucket(s)`,
        );
      },
    });

    if (this.rag?.isEnabled()) {
      map.set("searchKnowledgeBase", {
        definition: {
          type: "function",
          function: {
            name: "searchKnowledgeBase",
            description:
              "Searches the organisation's internal document corpus (SOPs, runbooks, " +
              "policies, lessons learned) and returns the most relevant chunks for a " +
              "natural-language query. Use this whenever the user asks a 'how do we…', " +
              "'what is the policy for…' or 'what does the procedure say about…' " +
              "style question. Answer the user by SUMMARISING the returned chunks and " +
              "CITING the document titles — never present a chunk's text as your own, " +
              "and never answer from this tool if it returns zero chunks.",
            parameters: {
              type: "object",
              properties: {
                query: {
                  type: "string",
                  description: "A natural-language query. Pass the user's question, lightly rephrased if needed.",
                },
                topK: {
                  type: "integer",
                  minimum: 1,
                  maximum: 10,
                  description: "How many chunks to return. Default comes from server configuration.",
                },
              },
              required: ["query"],
              additionalProperties: false,
            },
          },
        },
        execute: async (args, { tenant }) => {
          const parsed = searchKnowledgeBaseSchema.safeParse(args);
          if (!parsed.success) return errorResult(formatZodError(parsed.error));
          const rag = this.rag!;
          const searchOptions =
            parsed.data.topK !== undefined ? { topK: parsed.data.topK } : {};
          let retrieval: "hybrid" | "lexical" = "hybrid";
          let outcome;
          try {
            outcome = await rag.search(tenant.organizationId, parsed.data.query, searchOptions);
          } catch (error) {
            // Embeddings down: fall back to lexical-only retrieval rather than
            // inventing SOP text. Validation errors still propagate.
            if (!isRagEmbeddingFailure(error)) throw error;
            outcome = await rag.search(tenant.organizationId, parsed.data.query, {
              ...searchOptions,
              lexicalOnly: true,
            });
            retrieval = "lexical";
          }
          const trimmed = outcome.hits.map((hit) => ({
            documentId: hit.documentId,
            documentTitle: hit.title,
            chunkIndex: hit.chunkIndex,
            score: Number(hit.score.toFixed(4)),
            vectorScore: Number(hit.vectorScore.toFixed(4)),
            lexicalScore: Number(hit.lexicalScore.toFixed(4)),
            tags: hit.tags,
            content: hit.content,
          }));
          const citationHint =
            trimmed.length === 0
              ? "No matching chunks were found. Tell the user you cannot answer from the knowledge base."
              : retrieval === "lexical"
                ? "Cite each used document by title and chunk index, e.g. [Política de Refund, §2]. Retrieval was lexical-only because embeddings were unavailable."
                : "Cite each used document by title and chunk index, e.g. [Política de Refund, §2].";
          return jsonResult(
            {
              model: outcome.model,
              query: outcome.queryEcho,
              count: trimmed.length,
              chunks: trimmed,
              retrieval,
              citationHint,
            },
            `${trimmed.length} chunk(s) over ${outcome.model}${retrieval === "lexical" ? " (lexical)" : ""}`,
          );
        },
      });
    }

    if (this.ml?.isEnabled()) {
      map.set("getProcessRisk", {
        definition: {
          type: "function",
          function: {
            name: "getProcessRisk",
            description:
              "Returns the most recent cached SLA-risk snapshot for a process, computed " +
              "by the local LightGBM predictor. The result includes per-case risk " +
              "scores, an aggregate figure, and the model metadata (name, version, " +
              "framework, training-data fingerprint). CITE the model name and version " +
              "when quoting any number from this tool.",
            parameters: {
              type: "object",
              properties: {
                processId: { type: "string", description: "The process id or slug." },
              },
              required: ["processId"],
              additionalProperties: false,
            },
          },
        },
        execute: async (args, { tenant }) => {
          const parsed = mlProcessSchema.safeParse(args);
          if (!parsed.success) return errorResult(formatZodError(parsed.error));
          const record = await this.ml!.latest(tenant.organizationId, "sla-risk", parsed.data.processId);
          return trimPredictionForModel(record, "No SLA-risk snapshot yet for this process. Ask an operator to refresh it via POST /ai/ml/refresh/sla-risk.");
        },
      });

      map.set("getProcessConformance", {
        definition: {
          type: "function",
          function: {
            name: "getProcessConformance",
            description:
              "Returns the most recent cached conformance report for a process. Lists " +
              "the reference (modal) activity sequence and how closely other variants " +
              "match it, with a per-variant conformance score in [0, 1]. CITE the model " +
              "name and version when answering.",
            parameters: {
              type: "object",
              properties: {
                processId: { type: "string" },
              },
              required: ["processId"],
              additionalProperties: false,
            },
          },
        },
        execute: async (args, { tenant }) => {
          const parsed = mlProcessSchema.safeParse(args);
          if (!parsed.success) return errorResult(formatZodError(parsed.error));
          const record = await this.ml!.latest(tenant.organizationId, "conformance", parsed.data.processId);
          return trimPredictionForModel(record, "No conformance snapshot yet for this process.");
        },
      });

      map.set("listAnomalyPoints", {
        definition: {
          type: "function",
          function: {
            name: "listAnomalyPoints",
            description:
              "Returns the most recent cached anomaly-series snapshot for this " +
              "organisation. Each point has observed vs expected event counts, a " +
              "deviation in sigma, and an `isAnomaly` flag. Focus on the flagged " +
              "points and quote their timestamps when answering.",
            parameters: { type: "object", properties: {}, additionalProperties: false },
          },
        },
        execute: async (_args, { tenant }) => {
          const record = await this.ml!.latest(tenant.organizationId, "anomaly-series", null);
          return trimPredictionForModel(record, "No anomaly snapshot yet for this organisation.");
        },
      });

      map.set("getEventVolumeForecast", {
        definition: {
          type: "function",
          function: {
            name: "getEventVolumeForecast",
            description:
              "Returns the most recent cached event-volume forecast for this " +
              "organisation with 95% prediction intervals. Use for questions like " +
              "'how many events do we expect next hour?' and quote the interval, not " +
              "just the point forecast.",
            parameters: { type: "object", properties: {}, additionalProperties: false },
          },
        },
        execute: async (_args, { tenant }) => {
          const record = await this.ml!.latest(tenant.organizationId, "forecast", null);
          return trimPredictionForModel(record, "No forecast snapshot yet for this organisation.");
        },
      });
    }

    map.set("listRecentEvents", {
      definition: {
        type: "function",
        function: {
          name: "listRecentEvents",
          description:
            "Lists recent canonical events for the organization, optionally scoped to " +
            "one process. Returns compact rows (timestamp, type, source, outcome, " +
            "duration, correlationId). Use sparingly — this is sampling raw data, not " +
            "aggregated metrics.",
          parameters: {
            type: "object",
            properties: {
              processId: { type: "string" },
              windowMinutes: {
                type: "integer",
                minimum: 1,
                maximum: 10_080,
                default: 60,
              },
              limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
            },
            additionalProperties: false,
          },
        },
      },
      execute: async (args, { tenant }) => {
        const parsed = listEventsSchema.safeParse(args);
        if (!parsed.success) return errorResult(formatZodError(parsed.error));
        const now = Date.now();
        const page = await this.events.list({
          organizationId: tenant.organizationId,
          from: now - parsed.data.windowMinutes * 60_000,
          to: now,
          ...(parsed.data.processId ? { processId: parsed.data.processId } : {}),
          limit: parsed.data.limit,
        });
        const rows = page.items.map((event) => ({
          id: event.id,
          timestamp: new Date(event.timestamp).toISOString(),
          type: event.eventType,
          source: event.source,
          outcome: event.outcome,
          severity: event.severity,
          durationMs: event.durationMs,
          processId: event.processId,
          correlationId: event.correlationId,
        }));
        return jsonResult(
          { count: rows.length, events: rows },
          `${rows.length} event(s)`,
        );
      },
    });

    return map;
  }
}

function jsonResult(data: unknown, summary: string): ToolExecutionResult {
  return { content: JSON.stringify(data), summary };
}

function errorResult(message: string): ToolExecutionResult {
  return {
    content: JSON.stringify({ error: message }),
    summary: `error: ${message}`,
  };
}

function formatZodError(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
}

function isRagEmbeddingFailure(error: unknown): boolean {
  return error instanceof AppError && error.code === "dependency_unavailable";
}

/**
 * Shrinks a cached ML prediction before shipping it to the LLM.
 *
 * The payload can be hundreds of forecast points or anomaly buckets — the
 * context window would run out long before the user's question did. We
 * keep the structural metadata (counts, timestamps, model provenance) and
 * the top rows the agent needs to answer, and we tell the model
 * explicitly how to cite.
 */
function trimPredictionForModel(
  record: MlPredictionRecord | null,
  absentMessage: string,
): ToolExecutionResult {
  if (!record) {
    return jsonResult({ error: absentMessage }, "no snapshot");
  }

  const payload = record.payload as Record<string, unknown>;
  const trimmed = compactPayload(record.kind, payload);
  return jsonResult(
    {
      kind: record.kind,
      processId: record.processId,
      computedAt: new Date(record.computedAt).toISOString(),
      summary: record.summary,
      model: {
        name: record.modelName,
        version: record.modelVersion,
        framework: record.modelFramework,
        dataFingerprint: record.dataFingerprint,
      },
      citationHint: `Cite as "${record.modelName} ${record.modelVersion} (${record.modelFramework})"; always quote the computedAt timestamp.`,
      ...trimmed,
    },
    `${record.kind}: ${record.summary}`,
  );
}

function compactPayload(
  kind: MlPredictionKind,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  switch (kind) {
    case "sla-risk": {
      const cases = Array.isArray(payload.cases) ? (payload.cases as Array<Record<string, unknown>>) : [];
      const top = [...cases]
        .sort((a, b) => Number(b.risk ?? 0) - Number(a.risk ?? 0))
        .slice(0, 10);
      return { aggregateRisk: payload.aggregateRisk ?? null, caseCount: cases.length, topCases: top };
    }
    case "anomaly-series": {
      const points = Array.isArray(payload.points) ? (payload.points as Array<Record<string, unknown>>) : [];
      const flagged = points.filter((p) => p.isAnomaly === true).slice(0, 10);
      return {
        bucketMinutes: payload.bucketMinutes ?? null,
        bucketCount: points.length,
        flaggedAnomalies: flagged,
      };
    }
    case "forecast": {
      const points = Array.isArray(payload.points) ? (payload.points as Array<Record<string, unknown>>) : [];
      return {
        bucketMinutes: payload.bucketMinutes ?? null,
        horizonBuckets: payload.horizonBuckets ?? null,
        firstPoints: points.slice(0, 12),
      };
    }
    case "conformance": {
      const variants = Array.isArray(payload.variants) ? (payload.variants as Array<Record<string, unknown>>) : [];
      return {
        totalCases: payload.totalCases ?? 0,
        distinctVariants: payload.distinctVariants ?? 0,
        referenceVariant: payload.referenceVariant ?? [],
        referenceSupport: payload.referenceSupport ?? 0,
        conformanceScore: payload.conformanceScore ?? 0,
        topVariants: variants.slice(0, 5),
      };
    }
    default:
      return {};
  }
}
