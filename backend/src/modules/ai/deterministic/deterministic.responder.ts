import { Injectable, Logger } from "@nestjs/common";

import type { TenantContext } from "../../auth/tenant-context";
import { AiToolsService } from "../ai.tools";
import type { ChatMessage } from "../llm.client";
import { classifyIntent, lastUserText, type DeterministicIntent } from "./intent.classifier";
import { parseToolContent } from "./format";
import {
  renderAnomalias,
  renderHealth,
  renderMenu,
  renderPrevisao,
  renderRagDisabled,
  renderRisco,
  renderSignals,
  renderSop,
  renderToolMissing,
} from "./templates";

/**
 * No-LLM responder used when `AI_DETERMINISTIC_FALLBACK` is on and the LLM is
 * disabled or unavailable at the start of a turn.
 *
 * It classifies the last user message with pt-PT rules, runs the same
 * `AiToolsService` tools the LLM path uses (tenant taken from the request
 * context, never from the text), and fills pt-PT templates. Unrecognised
 * intents get a menu — never invented prose.
 */

export interface DeterministicTurnInput {
  tenant: TenantContext;
  messages: ChatMessage[];
}

export interface DeterministicToolTrace {
  name: string;
  summary: string;
}

export interface DeterministicAnswer {
  intent: DeterministicIntent;
  text: string;
  tools: DeterministicToolTrace[];
}

const RISK_PROCESS_LIMIT = 3;

@Injectable()
export class DeterministicResponder {
  private readonly logger = new Logger(DeterministicResponder.name);

  constructor(private readonly tools: AiToolsService) {}

  async answer(input: DeterministicTurnInput): Promise<DeterministicAnswer> {
    const query = lastUserText(input.messages);
    const intent = classifyIntent(query);
    const tenant = input.tenant;

    switch (intent) {
      case "saude":
        return this.answerHealth(tenant);
      case "sinais_criticos":
        return this.answerSignals(tenant);
      case "risco_sla":
        return this.answerRisco(tenant);
      case "previsao":
        return this.answerPrevisao(tenant);
      case "anomalias":
        return this.answerAnomalias(tenant);
      case "procedimento_sop":
        return this.answerSop(tenant, query);
      case "desconhecido":
        return { intent, text: renderMenu(), tools: [] };
    }
  }

  private async answerHealth(tenant: TenantContext): Promise<DeterministicAnswer> {
    const health = await this.callTool("getOperationalHealth", {}, tenant);
    if (!health) {
      return { intent: "saude", text: renderToolMissing("saude"), tools: [] };
    }
    return { intent: "saude", text: renderHealth(health.parsed), tools: [health.trace] };
  }

  private async answerSignals(tenant: TenantContext): Promise<DeterministicAnswer> {
    const signals = await this.callTool(
      "listSignals",
      { severities: ["high", "critical"], limit: 20 },
      tenant,
    );
    if (!signals) {
      return { intent: "sinais_criticos", text: renderToolMissing("sinais_criticos"), tools: [] };
    }
    return { intent: "sinais_criticos", text: renderSignals(signals.parsed), tools: [signals.trace] };
  }

  private async answerRisco(tenant: TenantContext): Promise<DeterministicAnswer> {
    const traces: DeterministicToolTrace[] = [];
    const processes = await this.callTool("listProcesses", {}, tenant);
    const signals = await this.callTool("listSignals", { limit: 20 }, tenant);
    if (processes) traces.push(processes.trace);
    if (signals) traces.push(signals.trace);

    if (!processes && !signals) {
      return { intent: "risco_sla", text: renderToolMissing("risco_sla"), tools: traces };
    }

    const risks: Array<{ processId: string; parsed: unknown }> = [];
    if (this.hasTool("getProcessRisk") && processes) {
      for (const processId of pickProcessIds(processes.parsed)) {
        const snapshot = await this.callTool("getProcessRisk", { processId }, tenant);
        if (!snapshot) continue;
        traces.push(snapshot.trace);
        risks.push({ processId, parsed: snapshot.parsed });
      }
    }

    return {
      intent: "risco_sla",
      text: renderRisco({
        processes: processes?.parsed ?? { error: "ferramenta listProcesses indisponível" },
        signals: signals?.parsed ?? { error: "ferramenta listSignals indisponível" },
        risks,
      }),
      tools: traces,
    };
  }

  private async answerPrevisao(tenant: TenantContext): Promise<DeterministicAnswer> {
    const traces: DeterministicToolTrace[] = [];
    const forecast = await this.callTool("getEventVolumeForecast", {}, tenant);
    if (forecast) traces.push(forecast.trace);

    let volume: CalledTool | null = null;
    if (!forecast || toolLooksLikeError(forecast.parsed)) {
      volume = await this.callTool("getEventVolume", {}, tenant);
      if (volume) traces.push(volume.trace);
    }

    if (!forecast && !volume) {
      return { intent: "previsao", text: renderToolMissing("previsao"), tools: traces };
    }

    return {
      intent: "previsao",
      text: renderPrevisao({
        forecast: forecast?.parsed ?? null,
        volume: volume?.parsed ?? null,
      }),
      tools: traces,
    };
  }

  private async answerAnomalias(tenant: TenantContext): Promise<DeterministicAnswer> {
    const traces: DeterministicToolTrace[] = [];
    const anomalies = await this.callTool("listAnomalyPoints", {}, tenant);
    if (anomalies) traces.push(anomalies.trace);

    let signals: CalledTool | null = null;
    if (!anomalies || toolLooksLikeError(anomalies.parsed)) {
      signals = await this.callTool("listSignals", { limit: 20 }, tenant);
      if (signals) traces.push(signals.trace);
    }

    if (!anomalies && !signals) {
      return { intent: "anomalias", text: renderToolMissing("anomalias"), tools: traces };
    }

    return {
      intent: "anomalias",
      text: renderAnomalias({
        anomalies: anomalies?.parsed ?? null,
        signals: signals?.parsed ?? null,
      }),
      tools: traces,
    };
  }

  private async answerSop(tenant: TenantContext, query: string): Promise<DeterministicAnswer> {
    if (!this.hasTool("searchKnowledgeBase")) {
      return { intent: "procedimento_sop", text: renderRagDisabled(), tools: [] };
    }
    const search = await this.callTool("searchKnowledgeBase", { query }, tenant);
    if (!search) {
      return { intent: "procedimento_sop", text: renderRagDisabled(), tools: [] };
    }
    return { intent: "procedimento_sop", text: renderSop(search.parsed), tools: [search.trace] };
  }

  private hasTool(name: string): boolean {
    return this.tools.definitions().some((tool) => tool.function.name === name);
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
    tenant: TenantContext,
  ): Promise<CalledTool | null> {
    if (!this.hasTool(name)) return null;
    const result = await this.tools.execute(name, JSON.stringify(args), {
      tenant,
      logger: this.logger,
    });
    return {
      parsed: parseToolContent(result.content),
      trace: { name, summary: result.summary },
    };
  }
}

interface CalledTool {
  parsed: unknown;
  trace: DeterministicToolTrace;
}

function toolLooksLikeError(parsed: unknown): boolean {
  return Boolean(
    parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof (parsed as { error: unknown }).error === "string",
  );
}

function pickProcessIds(parsed: unknown): string[] {
  if (!parsed || typeof parsed !== "object") return [];
  const processes = Array.isArray((parsed as { processes?: unknown }).processes)
    ? ((parsed as { processes: unknown[] }).processes)
    : [];
  const ranked = processes
    .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>) : null))
    .filter((item): item is Record<string, unknown> => item !== null && typeof item.id === "string")
    .sort((a, b) => rankProcess(a) - rankProcess(b));
  const ids: string[] = [];
  for (const process of ranked) {
    if (ids.length >= RISK_PROCESS_LIMIT) break;
    ids.push(String(process.id));
  }
  return ids;
}

function rankProcess(process: Record<string, unknown>): number {
  const status = typeof process.status === "string" ? process.status : "unknown";
  if (status === "critical") return 0;
  if (status === "degraded") return 1;
  if (status === "unknown") return 2;
  return 3;
}
