import { AppError } from "../../../common/errors/app-error";

/**
 * Hosts of hosted/cloud LLM and embedding APIs that the InsideMap local-AI
 * plan forbids. The product talks only to an OpenAI-compatible runtime the
 * operator runs (Ollama, vLLM, llama.cpp, TEI). Pointing `LLM_BASE_URL` at
 * one of these would send process data off the operator's infrastructure.
 *
 * Matching is by hostname suffix so `api.openai.com` and `eu.api.openai.com`
 * are both refused. Unknown private hosts (a GPU box on the LAN, a docker
 * service name) stay allowed — that is the production vLLM case.
 */
const CLOUD_LLM_HOST_SUFFIXES = [
  "openai.com",
  "anthropic.com",
  "generativelanguage.googleapis.com",
  "aiplatform.googleapis.com",
  "api.groq.com",
  "groq.com",
  "api.mistral.ai",
  "mistral.ai",
  "openrouter.ai",
  "together.xyz",
  "api.together.xyz",
  "fireworks.ai",
  "perplexity.ai",
  "cohere.ai",
  "cohere.com",
  "api-inference.huggingface.co",
  "router.huggingface.co",
  "api.x.ai",
  "x.ai",
  "api.deepseek.com",
  "deepseek.com",
  "api.moonshot.ai",
  "moonshot.ai",
  "openai.azure.com",
  "cognitiveservices.azure.com",
  "amazonaws.com",
  "cloud.langfuse.com",
] as const;

/**
 * Langfuse Cloud would ship traces (prompts, tool results) off-prem.
 * Self-hosted Langfuse on a private URL is the supported path.
 */
const CLOUD_OBSERVABILITY_HOST_SUFFIXES = ["cloud.langfuse.com"] as const;

export interface RuntimeUrlCheck {
  ok: boolean;
  hostname: string | null;
  reason?: string;
}

export function inspectLlmRuntimeUrl(raw: string): RuntimeUrlCheck {
  return inspectUrl(raw, CLOUD_LLM_HOST_SUFFIXES, "LLM");
}

export function inspectObservabilityUrl(raw: string): RuntimeUrlCheck {
  return inspectUrl(raw, CLOUD_OBSERVABILITY_HOST_SUFFIXES, "observability");
}

export function assertLocalLlmRuntimeUrl(raw: string): void {
  const check = inspectLlmRuntimeUrl(raw);
  if (!check.ok) {
    throw AppError.dependencyUnavailable(check.reason ?? "Cloud LLM runtime is forbidden.");
  }
}

export function assertLocalObservabilityUrl(raw: string): void {
  const check = inspectObservabilityUrl(raw);
  if (!check.ok) {
    throw AppError.dependencyUnavailable(check.reason ?? "Cloud observability is forbidden.");
  }
}

function inspectUrl(
  raw: string,
  suffixes: readonly string[],
  kind: string,
): RuntimeUrlCheck {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, hostname: null, reason: `${kind} base URL is not a valid URL.` };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname.length === 0) {
    return { ok: false, hostname: null, reason: `${kind} base URL has no hostname.` };
  }

  const blocked = suffixes.find((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));
  if (blocked) {
    return {
      ok: false,
      hostname,
      reason:
        `${kind} runtime at ${hostname} is a cloud API. InsideMap only talks to a ` +
        `self-hosted OpenAI-compatible runtime (Ollama, vLLM, llama.cpp, TEI). ` +
        `Set the base URL to a local or on-prem host.`,
    };
  }

  return { ok: true, hostname };
}
