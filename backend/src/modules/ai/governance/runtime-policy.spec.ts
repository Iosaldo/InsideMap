import { describe, expect, it } from "vitest";

import { AppError } from "../../../common/errors/app-error";
import {
  assertLocalLlmRuntimeUrl,
  assertLocalObservabilityUrl,
  inspectLlmRuntimeUrl,
  inspectObservabilityUrl,
} from "./runtime-policy";

describe("inspectLlmRuntimeUrl", () => {
  it("allows Ollama, vLLM and private hosts", () => {
    expect(inspectLlmRuntimeUrl("http://localhost:11434/v1").ok).toBe(true);
    expect(inspectLlmRuntimeUrl("http://127.0.0.1:11434/v1").ok).toBe(true);
    expect(inspectLlmRuntimeUrl("http://ollama:11434/v1").ok).toBe(true);
    expect(inspectLlmRuntimeUrl("http://gpu-host:8000/v1").ok).toBe(true);
    expect(inspectLlmRuntimeUrl("http://10.0.4.12:8000/v1").ok).toBe(true);
  });

  it("refuses known cloud LLM APIs", () => {
    const blocked = [
      "https://api.openai.com/v1",
      "https://api.anthropic.com/v1",
      "https://generativelanguage.googleapis.com/v1",
      "https://openrouter.ai/api/v1",
      "https://api.groq.com/openai/v1",
      "https://api.mistral.ai/v1",
      "https://api.x.ai/v1",
    ];
    for (const url of blocked) {
      const check = inspectLlmRuntimeUrl(url);
      expect(check.ok, url).toBe(false);
      expect(check.reason, url).toMatch(/cloud API/i);
    }
  });

  it("throws AppError when asserting a cloud URL", () => {
    expect(() => assertLocalLlmRuntimeUrl("https://api.openai.com/v1")).toThrow(AppError);
  });
});

describe("inspectObservabilityUrl", () => {
  it("allows a self-hosted Langfuse and refuses Langfuse Cloud", () => {
    expect(inspectObservabilityUrl("http://langfuse:3000").ok).toBe(true);
    expect(inspectObservabilityUrl("http://localhost:3001").ok).toBe(true);
    expect(inspectObservabilityUrl("https://cloud.langfuse.com").ok).toBe(false);
    expect(inspectObservabilityUrl("https://eu.cloud.langfuse.com").ok).toBe(false);
    expect(() => assertLocalObservabilityUrl("https://cloud.langfuse.com")).toThrow(AppError);
  });
});
