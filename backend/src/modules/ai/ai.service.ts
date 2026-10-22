import { Injectable, Logger, Optional } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import type { TenantContext } from "../auth/tenant-context";
import { AiToolsService } from "./ai.tools";
import { LlmClient, type ChatMessage } from "./llm.client";
import { AiAuditService } from "./governance/ai-audit.service";
import { AiObservability } from "./governance/ai-observability";
import { redactPiiIfEnabled } from "./governance/pii";
import { detectPromptInjection } from "./governance/prompt-injection";

/**
 * The assistant's orchestration layer.
 *
 * The design is deliberately simple for Phase 1: a short agent loop that calls
 * `chat/completions` non-streaming (so a tool_call decision cannot be split
 * across chunks), executes any tool the model asks for, and feeds the result
 * back. The loop ends when the model stops asking for tools, or when the
 * iteration cap trips — a small cap because a 7–9B local model is more likely
 * to loop on a bad call than to make genuine progress past four turns.
 *
 * The final user-facing answer is produced by a last streaming call with the
 * accumulated context and no tools attached, so the client sees tokens arrive
 * as the model generates them.
 */

const SYSTEM_PROMPT = `És o assistente de IA do InsideMap, uma Preventive Process Intelligence Platform.

Regras obrigatórias:
- Responde SEMPRE em português europeu (pt-PT), de forma clara, concisa e factual.
- NUNCA inventes números, nomes de processos, sinais, métricas ou citações. Se precisares
  de dados, invoca uma ferramenta. Se nenhuma ferramenta devolver o que precisas, diz
  "não sei" e explica o que faltou.
- Quando uma métrica for 'unknown' ou nula, respeita essa indicação: significa que o
  InsideMap não tem observações suficientes — nunca a traduzas para 0 nem para "saudável".
- Prefere ferramentas agregadas (listSignals, listProcesses, getOperationalHealth) antes de
  pedir eventos individuais. Pede eventos apenas quando o utilizador pedir detalhe.
- Cita os identificadores (processo, sinal) quando sejam úteis para o utilizador verificar.
- Nunca sugiras ações que escrevam no sistema; esta sessão é só de leitura.

Camada preditiva (ML):
- As ferramentas 'getProcessRisk', 'getProcessConformance', 'listAnomalyPoints' e
  'getEventVolumeForecast' consultam snapshots cacheados dos modelos locais
  (LightGBM para risco de SLA, IsolationForest+z-score para anomalias,
  ExponentialSmoothing para forecast, variant-LCS para conformance).
- Quando usares qualquer um desses valores, CITA sempre o modelo e a versão
  — por exemplo "(sla-risk v1, lightgbm, calculado às 09:14 UTC)". A
  'citationHint' devolvida pela ferramenta diz-te o formato exacto.
- Se a ferramenta devolver um erro de 'no snapshot', diz ao utilizador que não
  há previsão disponível e sugere invocar 'POST /ai/ml/refresh/*'.
- Nunca combines números de modelos diferentes na mesma frase sem o explicar.

Conhecimento documental (RAG):
- Se a ferramenta 'searchKnowledgeBase' estiver disponível, usa-a sempre que a pergunta for
  sobre procedimentos, políticas, SOPs ou documentação interna.
- Responde a partir dos trechos devolvidos; não parafraseies conhecimento geral quando a
  pergunta for específica à organização.
- CITA sempre a fonte: no final da resposta inclui uma lista de citações no formato
  '[Título do documento, §índice]'. Nunca inventes títulos de documentos.
- Se 'searchKnowledgeBase' devolver zero trechos, diz claramente que não encontraste nada
  na base de conhecimento e sugere ao utilizador reformular ou carregar a documentação
  pertinente.
`;

export interface AgentTurnInput {
  tenant: TenantContext;
  messages: ChatMessage[];
}

export type AgentStreamEvent =
  | { type: "status"; stage: "thinking" | "answering"; detail?: string }
  | { type: "tool"; name: string; summary: string }
  | { type: "token"; token: string }
  | { type: "done"; iterations: number }
  | { type: "error"; code: string; message: string };

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly maxIterations: number;
  private readonly config: AppConfigService;

  constructor(
    private readonly llm: LlmClient,
    private readonly tools: AiToolsService,
    config: AppConfigService,
    @Optional() private readonly audit?: AiAuditService,
    @Optional() private readonly observability?: AiObservability,
  ) {
    this.config = config;
    this.maxIterations = config.get("LLM_MAX_TOOL_ITERATIONS");
  }

  isEnabled(): boolean {
    return this.llm.isEnabled();
  }

  async health(): Promise<{
    enabled: boolean;
    available: boolean;
    model: string;
    baseUrl: string;
    detail?: string;
    tools: string[];
    governance: {
      piiRedaction: boolean;
      blockInjection: boolean;
      rateLimitPerMinute: number;
      langfuse: boolean;
      scheduler: boolean;
      transparencyNotice: string;
    };
  }> {
    const probe = await this.llm.probe();
    return {
      enabled: this.llm.isEnabled(),
      ...probe,
      tools: this.tools.definitions().map((tool) => tool.function.name),
      governance: {
        piiRedaction: this.config.get("AI_PII_REDACTION_ENABLED"),
        blockInjection: this.config.get("AI_BLOCK_INJECTION"),
        rateLimitPerMinute: this.config.get("AI_RATE_LIMIT_PER_MINUTE"),
        langfuse: this.config.get("LANGFUSE_ENABLED"),
        scheduler: this.config.get("AI_SCHEDULER_ENABLED"),
        transparencyNotice:
          "Está a interagir com um sistema de IA auto-hospedado do InsideMap. " +
          "As respostas são geradas por um modelo local e devem ser revistas por um humano " +
          "antes de qualquer decisão operacional. O sistema está classificado como risco " +
          "limitado (Regulamento (UE) 2024/1689, art.º 50.º) quando usado para análise de " +
          "processos, não para avaliar colaboradores individuais.",
      },
    };
  }

  /**
   * Runs one assistant turn: an agent loop followed by a streaming answer.
   *
   * This is an async generator so the controller can hand each yielded event
   * to the client as an SSE record without buffering the whole response. All
   * failures become `type: "error"` events rather than thrown exceptions
   * because the headers have already been written and a thrown error would
   * leave the client with a dangling connection.
   */
  async *runTurn(input: AgentTurnInput): AsyncGenerator<AgentStreamEvent, void, void> {
    if (!this.llm.isEnabled()) {
      yield {
        type: "error",
        code: "ai_disabled",
        message: "Local AI is disabled. Set LLM_ENABLED=true in the API environment.",
      };
      return;
    }

    const tenant = input.tenant;
    const started = Date.now();
    const lastUser = [...input.messages].reverse().find((message) => message.role === "user");
    const rawPrompt = lastUser?.content ?? "";
    const injection = detectPromptInjection(rawPrompt);
    const pii = redactPiiIfEnabled(rawPrompt, this.config.get("AI_PII_REDACTION_ENABLED"));

    if (injection.severity === "high" && this.config.get("AI_BLOCK_INJECTION")) {
      yield {
        type: "error",
        code: "validation_failed",
        message:
          "Pedido recusado: parece uma tentativa de injeção de prompt. Reformule a pergunta sobre o processo.",
      };
      await this.recordTurn({
        tenant,
        outcome: "blocked",
        prompt: rawPrompt,
        toolsCalled: [],
        latencyMs: Date.now() - started,
        injectionFlags: injection.flags,
        piiEntityTypes: pii.entities.map((entity) => entity.type),
      });
      return;
    }

    const redactedMessages = input.messages.map((message) =>
      message.role === "user"
        ? {
            ...message,
            content: redactPiiIfEnabled(message.content ?? "", this.config.get("AI_PII_REDACTION_ENABLED")).text,
          }
        : message,
    );

    const working: ChatMessage[] = [
      { role: "system", content: `${SYSTEM_PROMPT}\n\nContexto: organizationId=${tenant.organizationId}` },
      ...redactedMessages,
    ];

    const toolDefinitions = this.tools.definitions();
    let iterations = 0;
    const toolsCalled: string[] = [];
    let outcome: "ok" | "error" = "ok";
    let tokens = "";

    try {
      yield { type: "status", stage: "thinking" };

      while (iterations < this.maxIterations) {
        const response = await this.llm.chat({
          messages: working,
          tools: toolDefinitions,
          temperature: 0.1,
        });

        iterations += 1;
        const assistantMessage = response.message;

        // Even when the model asks for a tool, append the message in full so
        // the follow-up call has the complete history the OpenAI protocol
        // requires: assistant(tool_calls) → tool → assistant(final).
        working.push({
          role: "assistant",
          content: assistantMessage.content ?? "",
          ...(assistantMessage.tool_calls ? { tool_calls: assistantMessage.tool_calls } : {}),
        });

        const toolCalls = assistantMessage.tool_calls ?? [];
        if (toolCalls.length === 0) {
          break;
        }

        for (const call of toolCalls) {
          const result = await this.tools.execute(
            call.function.name,
            call.function.arguments,
            { tenant, logger: this.logger },
          );
          toolsCalled.push(call.function.name);
          yield { type: "tool", name: call.function.name, summary: result.summary };
          working.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: result.content,
          });
        }
      }

      yield { type: "status", stage: "answering" };

      // Stream the final answer. We re-send the working transcript without
      // tools attached so the model knows the agent phase is over and should
      // compose a user-facing reply from what it has.
      let gotAnyToken = false;
      for await (const chunk of this.llm.stream({ messages: working, temperature: 0.2 })) {
        if (chunk.type === "token") {
          gotAnyToken = true;
          tokens += chunk.token;
          yield { type: "token", token: chunk.token };
        }
      }

      // If streaming produced nothing — some runtimes drop the stream for a
      // very short answer — fall back to whatever the last non-stream call
      // already produced, so the user is never left with blank output.
      if (!gotAnyToken) {
        const fallback = working[working.length - 1];
        if (fallback && fallback.role === "assistant" && typeof fallback.content === "string" && fallback.content.length > 0) {
          yield { type: "token", token: fallback.content };
        }
      }

      yield { type: "done", iterations };
    } catch (error) {
      outcome = "error";
      const { code, message } = describeError(error);
      this.logger.warn(`AI turn failed: ${message}`);
      yield { type: "error", code, message };
    } finally {
      await this.recordTurn({
        tenant,
        outcome,
        prompt: rawPrompt,
        toolsCalled,
        latencyMs: Date.now() - started,
        injectionFlags: injection.flags,
        piiEntityTypes: pii.entities.map((entity) => entity.type),
        outputPreview: tokens.slice(0, 200),
      });
    }
  }

  private async recordTurn(input: {
    tenant: TenantContext;
    outcome: "ok" | "error" | "blocked";
    prompt: string;
    toolsCalled: readonly string[];
    latencyMs: number;
    injectionFlags: readonly string[];
    piiEntityTypes: readonly string[];
    outputPreview?: string;
  }): Promise<void> {
    const preview = redactPiiIfEnabled(
      input.prompt,
      this.config.get("AI_PII_REDACTION_ENABLED"),
    ).text.slice(0, 200);

    await this.audit?.record({
      tenant: input.tenant,
      surface: "chat",
      action: "turn",
      outcome: input.outcome,
      prompt: input.prompt,
      model: this.llm.modelName?.() ?? this.config.get("LLM_MODEL"),
      toolsCalled: input.toolsCalled,
      latencyMs: input.latencyMs,
      injectionFlags: input.injectionFlags,
      metadata: {
        pii: input.piiEntityTypes.join(","),
      },
    });

    await this.observability?.record({
      name: "ai.chat",
      organizationId: input.tenant.organizationId,
      model: this.config.get("LLM_MODEL"),
      inputPreview: preview,
      outputPreview: input.outputPreview,
      toolsCalled: input.toolsCalled,
      latencyMs: input.latencyMs,
      outcome: input.outcome,
    });
  }
}

function describeError(error: unknown): { code: string; message: string } {
  if (error instanceof AppError) {
    return { code: error.code, message: error.detail ?? error.message };
  }
  if (error instanceof Error) {
    return { code: "internal_error", message: error.message };
  }
  return { code: "internal_error", message: String(error) };
}
