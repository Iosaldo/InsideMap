import { Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";

/**
 * Provider-agnostic client for an OpenAI-compatible `chat/completions` endpoint.
 *
 * Phase 1 of the local-AI plan deliberately targets a single surface — the
 * OpenAI JSON wire protocol spoken by Ollama today and vLLM in production —
 * because that is the one call shape that survives swapping the runtime
 * underneath. The URL changes between `http://ollama:11434/v1` and
 * `http://gpu:8000/v1`; nothing in this module has to.
 *
 * The implementation uses native `fetch` + `ReadableStream` on purpose: adding
 * the full `openai` package for one endpoint would double the backend's install
 * footprint, drag in the browser polyfills, and tie us to its evolving
 * dependency tree. The wire format is small and stable enough to live here.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  /** Set on `role: "assistant"` when the model asked to call a tool. */
  tool_calls?: ToolCall[];
  /** Set on `role: "tool"` to attribute the result to a specific invocation. */
  tool_call_id?: string;
  /** Optional label for `role: "tool"`; some runtimes echo this back. */
  name?: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    /** Raw JSON string the model generated. Parsed by the caller. */
    arguments: string;
  };
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    /** JSON Schema. Validated by the model, re-validated by the executor. */
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  temperature?: number;
  /**
   * Absolute cap set per request. The config value is the ceiling; a caller may
   * ask for less (e.g. the agent loop uses a smaller budget per turn).
   */
  signal?: AbortSignal;
}

export interface ChatCompletionResult {
  message: ChatMessage;
  finishReason: "stop" | "tool_calls" | "length" | "content_filter" | "unknown";
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export type StreamingChunk =
  | { type: "token"; token: string }
  | { type: "done"; finishReason: ChatCompletionResult["finishReason"] };

@Injectable()
export class LlmClient {
  private readonly logger = new Logger(LlmClient.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly defaultTemperature: number;
  private readonly timeoutMs: number;
  private readonly enabled: boolean;

  constructor(config: AppConfigService) {
    this.enabled = config.get("LLM_ENABLED");
    this.baseUrl = stripTrailingSlash(config.get("LLM_BASE_URL"));
    this.apiKey = config.get("LLM_API_KEY");
    this.model = config.get("LLM_MODEL");
    this.defaultTemperature = config.get("LLM_TEMPERATURE");
    this.timeoutMs = config.get("LLM_REQUEST_TIMEOUT_MS");
  }

  /** Whether the operator has turned the local AI on at all. */
  isEnabled(): boolean {
    return this.enabled;
  }

  modelName(): string {
    return this.model;
  }

  /**
   * Reports whether the runtime at `baseUrl` is reachable right now.
   *
   * Used by the health endpoint and by `/ai/chat` to answer with a clear 503
   * instead of a timeout when Ollama is not up. Never throws — a dead runtime
   * is the normal case this exists to detect.
   */
  async probe(): Promise<{ available: boolean; model: string; baseUrl: string; detail?: string }> {
    if (!this.enabled) {
      return {
        available: false,
        model: this.model,
        baseUrl: this.baseUrl,
        detail: "LLM_ENABLED is false",
      };
    }

    try {
      const response = await this.fetchWithTimeout(`${this.baseUrl}/models`, { method: "GET" }, 3_000);
      if (!response.ok) {
        return {
          available: false,
          model: this.model,
          baseUrl: this.baseUrl,
          detail: `Runtime returned HTTP ${response.status}`,
        };
      }
      return { available: true, model: this.model, baseUrl: this.baseUrl };
    } catch (error) {
      // `fetchWithTimeout` wraps native errors in `AppError`; the connection
      // reason we actually want for the operator is in `.detail`, not in the
      // generic `.message` the base class carries.
      const detail =
        error instanceof AppError
          ? (error.detail ?? error.message)
          : errorMessage(error);
      return {
        available: false,
        model: this.model,
        baseUrl: this.baseUrl,
        detail,
      };
    }
  }

  /**
   * Non-streaming chat completion. Used by the agent loop so tool-call
   * decisions can be inspected before any token is sent to the client.
   */
  async chat(request: ChatCompletionRequest): Promise<ChatCompletionResult> {
    this.ensureEnabled();

    const body = {
      model: this.model,
      messages: request.messages,
      stream: false,
      temperature: request.temperature ?? this.defaultTemperature,
      ...(request.tools && request.tools.length > 0 ? { tools: request.tools } : {}),
    };

    const response = await this.callRuntime(body, request.signal);
    const payload = await parseJson(response, this.logger);
    const choice = payload.choices?.[0];
    if (!choice) {
      throw AppError.dependencyUnavailable("LLM returned no choices in response");
    }

    const message = choice.message as ChatMessage;
    return {
      message,
      finishReason: normaliseFinishReason(choice.finish_reason),
      usage: payload.usage
        ? {
            promptTokens: payload.usage.prompt_tokens ?? 0,
            completionTokens: payload.usage.completion_tokens ?? 0,
            totalTokens: payload.usage.total_tokens ?? 0,
          }
        : undefined,
    };
  }

  /**
   * Streaming chat completion. Yields tokens as they arrive from the runtime.
   *
   * Tools are deliberately not advertised on the streaming call: the agent
   * loop runs non-streaming so that a tool-call decision cannot be split
   * across chunks, and this method is reached only once the model has nothing
   * more to decide and is composing the final answer for the user.
   */
  async *stream(request: ChatCompletionRequest): AsyncGenerator<StreamingChunk, void, void> {
    this.ensureEnabled();

    const body = {
      model: this.model,
      messages: request.messages,
      stream: true,
      temperature: request.temperature ?? this.defaultTemperature,
    };

    const response = await this.callRuntime(body, request.signal);
    if (!response.body) {
      throw AppError.dependencyUnavailable("LLM streaming response had no body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finishReason: ChatCompletionResult["finishReason"] = "stop";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // Server-sent events arrive as `data: {...}\n\n` records. Partial
        // chunks are kept in `buffer` until the next read completes them.
        let separatorIndex: number;
        while ((separatorIndex = buffer.indexOf("\n\n")) !== -1) {
          const rawEvent = buffer.slice(0, separatorIndex);
          buffer = buffer.slice(separatorIndex + 2);
          const line = rawEvent.trim();
          if (!line.startsWith("data:")) continue;

          const data = line.slice("data:".length).trim();
          if (data === "[DONE]") {
            yield { type: "done", finishReason };
            return;
          }

          try {
            const parsed = JSON.parse(data) as {
              choices?: Array<{
                delta?: { content?: string };
                finish_reason?: string | null;
              }>;
            };
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.content) {
              yield { type: "token", token: delta.content };
            }
            const reason = parsed.choices?.[0]?.finish_reason;
            if (reason) {
              finishReason = normaliseFinishReason(reason);
            }
          } catch (error) {
            // A single malformed SSE record should not kill the stream; log it
            // and keep draining. If every record fails the stream will end
            // naturally with no tokens emitted.
            this.logger.warn(`Discarding malformed SSE chunk: ${errorMessage(error)}`);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    yield { type: "done", finishReason };
  }

  private ensureEnabled(): void {
    if (!this.enabled) {
      throw decorateLlmError(
        AppError.dependencyUnavailable(
          "Local AI is disabled. Set LLM_ENABLED=true and point LLM_BASE_URL at a running Ollama/vLLM.",
        ),
        { kind: "disabled" },
      );
    }
  }

  private async callRuntime(body: unknown, signal?: AbortSignal): Promise<Response> {
    const url = `${this.baseUrl}/chat/completions`;
    const response = await this.fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
          Accept: body && (body as { stream?: boolean }).stream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(body),
        signal,
      },
      this.timeoutMs,
    );

    if (!response.ok) {
      const text = await safeText(response);
      throw decorateLlmError(
        AppError.dependencyUnavailable(
          `LLM runtime returned HTTP ${response.status}: ${truncate(text, 300)}`,
        ),
        { kind: "http", httpStatus: response.status },
      );
    }

    return response;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    // Compose any caller-supplied signal with the timeout controller: either
    // tripping aborts the request. Native `AbortSignal.any` is Node 20+, which
    // this project already requires.
    const signal = init.signal
      ? AbortSignal.any([controller.signal, init.signal as AbortSignal])
      : controller.signal;

    try {
      return await fetch(url, { ...init, signal });
    } catch (error) {
      if (controller.signal.aborted) {
        throw decorateLlmError(
          AppError.dependencyUnavailable(
            `LLM runtime did not respond within ${timeoutMs} ms (${url})`,
          ),
          { kind: "timeout" },
        );
      }
      throw decorateLlmError(
        AppError.dependencyUnavailable(
          `LLM runtime unreachable at ${url}: ${errorMessage(error)}`,
        ),
        { kind: "transport" },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

function normaliseFinishReason(value: unknown): ChatCompletionResult["finishReason"] {
  if (value === "stop" || value === "tool_calls" || value === "length" || value === "content_filter") {
    return value;
  }
  return "unknown";
}

interface ChatCompletionWirePayload {
  choices?: Array<{
    message?: ChatMessage;
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

async function parseJson(response: Response, logger: Logger): Promise<ChatCompletionWirePayload> {
  try {
    return (await response.json()) as ChatCompletionWirePayload;
  } catch (error) {
    logger.error(`LLM returned unparseable JSON: ${errorMessage(error)}`);
    throw AppError.dependencyUnavailable("LLM returned a non-JSON response");
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "<unreadable body>";
  }
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Classification of an LLM-client failure for the start-of-turn fallback.
 *
 * Transport, timeout, HTTP 5xx and 429 may switch to the deterministic
 * responder. A request validation error (other 4xx) must not — the payload
 * is wrong, not the runtime.
 */
export type LlmFailureKind = "disabled" | "timeout" | "transport" | "http";

export interface LlmFailureDecoration {
  kind: LlmFailureKind;
  httpStatus?: number;
}

const LLM_FAILURE = "llmFailure";

function decorateLlmError(error: AppError, decoration: LlmFailureDecoration): AppError {
  Object.assign(error, { [LLM_FAILURE]: decoration });
  return error;
}

function readLlmFailure(error: unknown): LlmFailureDecoration | null {
  if (!(error instanceof AppError)) return null;
  const tagged = (error as AppError & { [LLM_FAILURE]?: LlmFailureDecoration })[LLM_FAILURE];
  if (tagged) return tagged;

  const detail = `${error.detail ?? ""} ${error.message}`;
  if (/Local AI is disabled|LLM_ENABLED is false/.test(detail)) return { kind: "disabled" };
  if (/did not respond within/.test(detail)) return { kind: "timeout" };
  if (/LLM runtime unreachable/.test(detail)) return { kind: "transport" };
  const http = detail.match(/LLM runtime returned HTTP (\d{3})/);
  if (http) return { kind: "http", httpStatus: Number(http[1]) };
  return null;
}

export function isDeterministicFallbackEligible(error: unknown): boolean {
  if (!(error instanceof AppError) || error.code !== "dependency_unavailable") {
    return false;
  }
  const failure = readLlmFailure(error);
  if (!failure) return false;
  if (failure.kind === "timeout" || failure.kind === "transport" || failure.kind === "disabled") {
    return true;
  }
  if (failure.kind === "http" && failure.httpStatus !== undefined) {
    return failure.httpStatus === 429 || failure.httpStatus >= 500;
  }
  return false;
}
