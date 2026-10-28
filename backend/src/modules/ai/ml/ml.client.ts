import { Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import { AppConfigService } from "../../../config/config.service";
import type {
  MlAnomalyResponse,
  MlConformanceResponse,
  MlEventPayload,
  MlForecastResponse,
  MlHealthResponse,
  MlSlaRiskResponse,
} from "./ml.types";

/**
 * Typed HTTP client for the Python ML micro-service.
 *
 * Shares the bones of Phase 1's `LlmClient` on purpose: native `fetch`,
 * bounded timeouts, every failure surfaced as `AppError.dependencyUnavailable`
 * with the originating URL. The ML service is an internal dependency that
 * can go away any time (restart, model reload), so the goal is to tell the
 * caller fast rather than hang.
 *
 * This client is kept pure — no persistence, no tenant scope — so the
 * service layer above can decide what to do with the result (store it,
 * return it to the controller, feed it to the AI agent).
 */

export interface SlaRiskRequest {
  organizationId: string;
  processId: string;
  slaTargetMs: number | null;
  nowMs?: number;
  events: MlEventPayload[];
}

export interface AnomalyRequest {
  organizationId: string;
  bucketMinutes?: number;
  events: MlEventPayload[];
}

export interface ForecastRequest {
  organizationId: string;
  bucketMinutes?: number;
  horizonBuckets?: number;
  events: MlEventPayload[];
}

export interface ConformanceRequest {
  organizationId: string;
  processId: string;
  events: MlEventPayload[];
}

@Injectable()
export class MlClient {
  private readonly logger = new Logger(MlClient.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly enabled: boolean;

  constructor(config: AppConfigService) {
    this.enabled = config.get("ML_ENABLED");
    this.baseUrl = stripTrailingSlash(config.get("ML_BASE_URL"));
    this.apiKey = config.get("ML_API_KEY");
    this.timeoutMs = config.get("ML_REQUEST_TIMEOUT_MS");
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Short probe. Never throws — a dead service is the normal case this exists to detect. */
  async probe(): Promise<{ available: boolean; baseUrl: string; detail?: string; models?: MlHealthResponse["models"] }> {
    if (!this.enabled) {
      return { available: false, baseUrl: this.baseUrl, detail: "ML_ENABLED is false" };
    }
    try {
      const response = await this.fetchWithTimeout(`${this.baseUrl}/health`, { method: "GET" }, 3_000);
      if (!response.ok) {
        return { available: false, baseUrl: this.baseUrl, detail: `Runtime returned HTTP ${response.status}` };
      }
      const body = (await response.json()) as MlHealthResponse;
      return { available: true, baseUrl: this.baseUrl, models: body.models };
    } catch (error) {
      return {
        available: false,
        baseUrl: this.baseUrl,
        detail: error instanceof AppError ? (error.detail ?? error.message) : errorMessage(error),
      };
    }
  }

  async slaRisk(request: SlaRiskRequest): Promise<MlSlaRiskResponse> {
    return this.post<MlSlaRiskResponse>("/predict/sla-risk", request);
  }

  async anomalies(request: AnomalyRequest): Promise<MlAnomalyResponse> {
    return this.post<MlAnomalyResponse>("/anomalies", request);
  }

  async forecast(request: ForecastRequest): Promise<MlForecastResponse> {
    return this.post<MlForecastResponse>("/forecast", request);
  }

  async conformance(request: ConformanceRequest): Promise<MlConformanceResponse> {
    return this.post<MlConformanceResponse>("/conformance", request);
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    this.ensureEnabled();
    const url = `${this.baseUrl}${path}`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.apiKey.length > 0) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await this.fetchWithTimeout(
      url,
      { method: "POST", headers, body: JSON.stringify(body) },
      this.timeoutMs,
    );

    if (!response.ok) {
      const text = await safeText(response);
      throw AppError.dependencyUnavailable(
        `ML runtime at ${path} returned HTTP ${response.status}: ${truncate(text, 300)}`,
      );
    }

    try {
      return (await response.json()) as T;
    } catch (error) {
      this.logger.error(`ML runtime returned unparseable JSON for ${path}: ${errorMessage(error)}`);
      throw AppError.dependencyUnavailable(`ML runtime returned non-JSON at ${path}`);
    }
  }

  private ensureEnabled(): void {
    if (!this.enabled) {
      throw AppError.dependencyUnavailable(
        "ML service is disabled. Set ML_ENABLED=true and ensure the Python ml-service is reachable.",
      );
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([controller.signal, init.signal as AbortSignal])
      : controller.signal;

    try {
      return await fetch(url, { ...init, signal });
    } catch (error) {
      if (controller.signal.aborted) {
        throw AppError.dependencyUnavailable(
          `ML runtime did not respond within ${timeoutMs} ms (${url})`,
        );
      }
      throw AppError.dependencyUnavailable(
        `ML runtime unreachable at ${url}: ${errorMessage(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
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
