import { z } from "zod";

/**
 * Environment contract.
 *
 * Validated once at boot and never read from `process.env` again. A deployment
 * with a missing secret must fail on startup, not on the first request that
 * happens to need it.
 */

const secret = (minLength: number) =>
  z
    .string()
    .min(minLength, `must be at least ${minLength} characters of high-entropy material`);

export const configurationSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    API_BASE_PATH: z.string().default("/api/v1"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

    DATABASE_URL: z.string().url().optional(),
    /**
     * Session connection used only by the migration engine.
     *
     * Prisma's migrations cannot run through a transaction pooler — they fail
     * with `42P05: prepared statement "s1" already exists` regardless of the
     * `pgbouncer=true` flag, which only helps the query engine. Read by Prisma
     * from the environment rather than by the application, and declared here so
     * that a deployment missing it is visible in one place with everything else.
     */
    DIRECT_URL: z.string().url().optional(),
    REDIS_URL: z.string().url().optional(),

    /**
     * Key for encrypting integration credentials at rest.
     *
     * 32 bytes, base64-encoded, consumed by AES-256-GCM. Required only once a
     * deployment stores a provider credential; the check lives in the refinement
     * below so that a memory-driver run needs no key at all.
     */
    ENCRYPTION_KEY: z.string().optional(),

    /**
     * Selects the adapter set. `memory` runs the full pipeline with in-process
     * implementations of every port — used by the test suite and by anyone who
     * wants to explore the system without provisioning infrastructure.
     */
    PERSISTENCE_DRIVER: z.enum(["postgres", "memory"]).default("postgres"),
    STREAM_DRIVER: z.enum(["redis", "memory"]).default("redis"),

    JWT_SECRET: secret(32).optional(),
    JWT_REFRESH_SECRET: secret(32).optional(),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    JWT_REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 30),

    /**
     * Operator credential for `POST /accounts`.
     *
     * Optional, and the endpoint fails closed when it is absent: an unset token
     * disables account provisioning entirely rather than leaving tenant
     * creation open to anyone who can reach the API. Deployments that want
     * self-serve signup set it and put their own front end in front of it.
     */
    PROVISIONING_TOKEN: secret(32).optional(),

    CORS_ORIGIN: z.string().default("http://localhost:3000"),

    /**
     * Where the console lives, for the redirect that ends an OAuth round trip.
     *
     * Separate from CORS_ORIGIN, which may list several: a redirect has exactly
     * one destination, and picking the first of a list would silently send
     * people to whichever entry happened to be written first.
     */
    CONSOLE_URL: z.string().url().default("http://localhost:3000"),

    /**
     * Where providers reach this API from the public internet.
     *
     * Only used to compose the webhook URL handed over when a source is
     * connected. It cannot be derived: `PORT` is what the process binds
     * locally, which behind a load balancer or a tunnel is not the address
     * Stripe will post to — and handing an operator a URL that resolves to
     * nothing is worse than asking for one, because it fails at the provider
     * hours later with no clue pointing back here.
     */
    PUBLIC_API_URL: z.string().url().optional(),

    /**
     * OAuth credentials, per provider.
     *
     * Both halves are optional and a provider is enabled only when both are
     * present. An id without a secret is a half-configured provider that fails
     * at the token exchange — after the person has already left for Google and
     * come back — so it is treated as not configured at all.
     */
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),

    /**
     * Connecting a GitHub *source*, which is a different OAuth App from signing
     * in with GitHub above.
     *
     * They cannot share one: GitHub matches a redirect_uri on host and port, and
     * the two callbacks land in different places — sign-in returns through the
     * console, a source authorization returns to the API. Deliberately no
     * fallback to `GITHUB_CLIENT_ID`, because a silent fallback is how the two
     * would end up sharing an app and failing at the redirect, which is a
     * confusing failure to debug from the error GitHub shows.
     */
    GITHUB_CONNECTOR_CLIENT_ID: z.string().optional(),
    GITHUB_CONNECTOR_CLIENT_SECRET: z.string().optional(),

    /** Rejects webhook deliveries whose signed timestamp is outside this window. */
    WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
    /** Hard cap on a single ingestion body, enforced before JSON parsing. */
    MAX_EVENT_PAYLOAD_BYTES: z.coerce.number().int().positive().default(256 * 1024),
    /** Events stamped further into the future than this are rejected as clock-skewed. */
    MAX_EVENT_CLOCK_SKEW_SECONDS: z.coerce.number().int().positive().default(300),

    INGEST_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),

    /**
     * Per-address quota for the endpoints that run before a credential exists:
     * sign-in, signup and email verification. Low, because a person signing in
     * does it once and a script doing it a thousand times is the case this
     * exists for.
     */
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),

    EVENT_STREAM_KEY: z.string().default("insightos:events"),
    EVENT_STREAM_GROUP: z.string().default("event-processors"),
    EVENT_STREAM_MAX_DELIVERIES: z.coerce.number().int().positive().default(5),

    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),

    /**
     * Local AI assistant (Phase 1 PoC).
     *
     * `LLM_ENABLED=false` keeps the AI endpoints registered but makes every
     * request fail fast with `dependency_unavailable`, so a deployment that
     * ships without an LLM returns an explicit "not configured" instead of a
     * long hanging request that eventually times out against localhost:11434.
     *
     * The URL points at an OpenAI-compatible endpoint — Ollama (`/v1`) in
     * development, vLLM in production — so the same client code switches
     * runtimes with an environment variable.
     */
    LLM_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    LLM_BASE_URL: z.string().url().default("http://localhost:11434/v1"),
    /**
     * Model tag resolved by the runtime. Must match something the runtime has
     * actually loaded — Ollama returns a 404 on the first call otherwise, which
     * is the only way to notice a typo in a model name.
     */
    LLM_MODEL: z.string().default("qwen2.5:7b-instruct"),
    /**
     * Credential forwarded as a bearer token. Ignored by Ollama, required by
     * most hosted OpenAI-compatible gateways; defaulting to a sentinel keeps
     * both working from the same code path.
     */
    LLM_API_KEY: z.string().default("local"),
    /** Hard cap on a single LLM round trip. Local 7–9B models can take 30 s+ on CPU. */
    LLM_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    /** How many tool-calling turns the agent is allowed before it must answer. */
    LLM_MAX_TOOL_ITERATIONS: z.coerce.number().int().min(1).max(10).default(4),
    LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.2),

    /**
     * Local RAG (Phase 2 PoC) — Retrieval-Augmented Generation.
     *
     * Builds on Phase 1: the same OpenAI-compatible runtime also serves the
     * embedding model (`POST /v1/embeddings`). Disabled by default so a
     * deployment that only wants the chat assistant does not have to carry
     * the embedding model's extra 1–2 GB of weights.
     *
     * The embedding dimension is a *schema* decision: changing it needs a
     * database migration (the vector column is fixed at `vector(N)`). The
     * default — 1024 — matches both `bge-m3` and `qwen3-embedding:0.6b`,
     * which keeps the choice flexible without re-indexing. Model changes
     * within the same dimension still invalidate stored embeddings and are
     * detected at query time via the `embeddingModel` column.
     */
    RAG_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    EMBEDDING_MODEL: z.string().default("bge-m3"),
    /** Fixed by the schema. 1024 covers BGE-M3 and Qwen3-Embedding; swapping to a model with a different dimension requires a migration. */
    EMBEDDING_DIM: z.coerce.number().int().positive().default(1024),
    /** Approximate chunk size in characters. 300-800 tokens ≈ 1_200-3_200 chars. */
    RAG_CHUNK_SIZE_CHARS: z.coerce.number().int().min(200).max(8_000).default(1_600),
    /** Overlap between adjacent chunks to keep ideas that straddle a boundary addressable. */
    RAG_CHUNK_OVERLAP_CHARS: z.coerce.number().int().min(0).max(2_000).default(200),
    /** Maximum chunks returned per retrieval. Capped to keep the context window healthy. */
    RAG_SEARCH_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
    /** Weight given to the vector similarity in hybrid search. The remainder goes to the lexical score. */
    RAG_HYBRID_VECTOR_WEIGHT: z.coerce.number().min(0).max(1).default(0.7),
    /** Hard cap on a single document body, enforced before ingestion. */
    RAG_MAX_DOCUMENT_BYTES: z.coerce.number().int().positive().default(1_000_000),
    /** How many embedding inputs we send to the runtime in one HTTP call. */
    RAG_EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(16),

    /**
     * Local predictive layer (Phase 3 of the local-AI plan).
     *
     * `ML_ENABLED=false` keeps the /ai/ml/* endpoints registered but makes
     * every request fail fast with `dependency_unavailable`, so a deployment
     * that ships without the Python service returns a clear "not configured"
     * instead of a long hanging request against localhost:8000.
     *
     * `ML_API_KEY` is a shared bearer token; the ML service refuses requests
     * without it unless it was also started without one. Pass `""` here only
     * in local development against a service that is intentionally open.
     */
    ML_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    ML_BASE_URL: z.string().url().default("http://localhost:8000"),
    ML_API_KEY: z.string().default(""),
    /** Hard cap on a single ML round trip. The forecast endpoint is CPU-heavy. */
    ML_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
    /**
     * How many events the Node side ships per refresh. The ML side builds a
     * case table in-process; sending the whole lifetime log would blow a
     * tenant's working set.
     */
    ML_REFRESH_EVENT_LIMIT: z.coerce.number().int().min(100).max(50_000).default(5_000),
  })
  .superRefine((env, ctx) => {
    // Driver selection decides which connection strings are actually required,
    // so the dependency is expressed here rather than as a blanket `.optional()`.
    if (env.PERSISTENCE_DRIVER === "postgres" && !env.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required when PERSISTENCE_DRIVER=postgres",
      });
    }
    if (env.STREAM_DRIVER === "redis" && !env.REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["REDIS_URL"],
        message: "REDIS_URL is required when STREAM_DRIVER=redis",
      });
    }
    // Checked whenever present, in every environment: a key of the wrong length
    // fails inside the cipher at the moment a credential is written, which is
    // the worst possible time to discover it.
    if (env.ENCRYPTION_KEY !== undefined && decodedKeyLength(env.ENCRYPTION_KEY) !== 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENCRYPTION_KEY"],
        message: "must be 32 bytes, base64-encoded (generate with: openssl rand -base64 32)",
      });
    }

    if (env.NODE_ENV === "production") {
      // Integration credentials are stored encrypted, so a production deployment
      // without a key can either refuse to boot or silently keep secrets in
      // plaintext. It refuses.
      if (!env.ENCRYPTION_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ENCRYPTION_KEY"],
          message: "ENCRYPTION_KEY is required in production to encrypt stored credentials",
        });
      }
      if (!env.JWT_SECRET || !env.JWT_REFRESH_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["JWT_SECRET"],
          message: "JWT_SECRET and JWT_REFRESH_SECRET are required in production",
        });
      }
      if (env.JWT_SECRET && env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["JWT_REFRESH_SECRET"],
          message: "refresh secret must differ from the access secret",
        });
      }
    }
  });

/**
 * Byte length of a base64 value, or -1 when it is not base64 at all.
 *
 * Node's base64 decoder is lenient — it ignores characters it does not
 * recognise rather than throwing — so a typo'd key decodes to something shorter
 * instead of failing. Comparing the decoded length is what catches that.
 */
function decodedKeyLength(value: string): number {
  try {
    return Buffer.from(value, "base64").length;
  } catch {
    return -1;
  }
}

export type AppConfig = z.infer<typeof configurationSchema>;

/**
 * Parses and freezes the environment.
 *
 * Errors are aggregated so a fresh deployment learns about every missing
 * variable at once instead of one redeploy at a time.
 */
export function loadConfiguration(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configurationSchema.safeParse(source);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  return Object.freeze(parsed.data);
}
