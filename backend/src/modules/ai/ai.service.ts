import { Injectable, Logger, Optional } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import type { TenantContext } from "../auth/tenant-context";
import { AiToolsService } from "./ai.tools";
import { DeterministicResponder } from "./deterministic/deterministic.responder";
import { LlmClient, isDeterministicFallbackEligible, type ChatMessage } from "./llm.client";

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

const SYSTEM_PROMPT = `Chamas-te Katta. És a assistente de IA do InsideMap, uma Preventive Process Intelligence Platform.
Quando te perguntarem o nome, responde Katta.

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
  | {
      type: "status";
      stage: "thinking" | "answering";
      detail?: string;
      provider?: "deterministic";
      degraded?: boolean;
    }
  | { type: "tool"; name: string; summary: string }
  | { type: "token"; token: string }
  | { type: "done"; iterations: number; provider?: "deterministic"; degraded?: boolean }
  | { type: "error"; code: string; message: string };

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly maxIterations: number;
  private readonly deterministicFallbackEnabled: boolean;

  constructor(
    private readonly llm: LlmClient,
    private readonly tools: AiToolsService,
    config: AppConfigService,
    @Optional() private readonly deterministic?: DeterministicResponder,
  ) {
    this.maxIterations = config.get("LLM_MAX_TOOL_ITERATIONS");
    this.deterministicFallbackEnabled = config.get("AI_DETERMINISTIC_FALLBACK");
  }

  isEnabled(): boolean {
    return this.llm.isEnabled();
  }

  isDeterministicFallbackEnabled(): boolean {
    return this.deterministicFallbackEnabled && this.deterministic !== undefined;
  }

  /** Chat can run when the LLM is on, or when the deterministic fallback is armed. */
  isChatAvailable(): boolean {
    return this.llm.isEnabled() || this.isDeterministicFallbackEnabled();
  }

  async health(): Promise<{
    name: string;
    enabled: boolean;
    available: boolean;
    model: string;
    baseUrl: string;
    detail?: string;
    tools: string[];
    deterministicFallback: boolean;
  }> {
    const probe = await this.llm.probe();
    return {
      name: "Katta",
      enabled: this.llm.isEnabled(),
      ...probe,
      tools: this.tools.definitions().map((tool) => tool.function.name),
      deterministicFallback: this.isDeterministicFallbackEnabled(),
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
      if (this.isDeterministicFallbackEnabled()) {
        yield* this.runDeterministicTurn(input);
        return;
      }
      yield {
        type: "error",
        code: "ai_disabled",
        message: "Local AI is disabled. Set LLM_ENABLED=true in the API environment.",
      };
      return;
    }

    const tenant = input.tenant;
    const working: ChatMessage[] = [
      { role: "system", content: `${SYSTEM_PROMPT}\n\nContexto: organizationId=${tenant.organizationId}` },
      ...input.messages,
    ];

    const toolDefinitions = this.tools.definitions();
    let iterations = 0;
    let llmTurnStarted = false;

    try {
      yield { type: "status", stage: "thinking" };

      while (iterations < this.maxIterations) {
        const response = await this.llm.chat({
          messages: working,
          tools: toolDefinitions,
          temperature: 0.1,
        });

        llmTurnStarted = true;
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
      if (
        !llmTurnStarted &&
        this.isDeterministicFallbackEnabled() &&
        isDeterministicFallbackEligible(error)
      ) {
        this.logger.warn(
          `LLM unavailable at start of turn; answering through DeterministicResponder (${describeError(error).message})`,
        );
        yield* this.runDeterministicTurn(input);
        return;
      }
      const { code, message } = describeError(error);
      this.logger.warn(`AI turn failed: ${message}`);
      yield { type: "error", code, message };
    }
  }

  private async *runDeterministicTurn(
    input: AgentTurnInput,
  ): AsyncGenerator<AgentStreamEvent, void, void> {
    const responder = this.deterministic;
    if (!responder) {
      yield {
        type: "error",
        code: "ai_disabled",
        message: "Deterministic fallback is not wired.",
      };
      return;
    }
    yield { type: "status", stage: "thinking", provider: "deterministic", degraded: true };
    const answer = await responder.answer(input);
    for (const tool of answer.tools) {
      yield { type: "tool", name: tool.name, summary: tool.summary };
    }
    yield { type: "status", stage: "answering", provider: "deterministic", degraded: true };
    if (answer.text.length > 0) {
      yield { type: "token", token: answer.text };
    }
    yield { type: "done", iterations: 1, provider: "deterministic", degraded: true };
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
