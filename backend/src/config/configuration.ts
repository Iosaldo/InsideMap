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
     * Prisma client pool size for one Nest process.
     *
     * Do not use 1 on this API: that is a serverless recipe and produces P2024
     * under concurrent dashboard loads. `instances × DATABASE_POOL_SIZE` must
     * stay below the pooler/Postgres cap. Default 5 is conservative for one
     * instance; production should set this explicitly. Cap 20 so a typo cannot
     * stampede Supabase.
     */
    DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(20).default(5),
    /**
     * Seconds Prisma waits for a free client-pool slot. Raising this does not
     * create capacity — it only makes P2024 slower. Keep it at 10 unless you
     * have measured otherwise.
     */
    DATABASE_POOL_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(30).default(10),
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
     * Where the console lives, for the redirect that ends an OAuth round trip
     * and for one-time links in verification and password-reset mail.
     *
     * Separate from CORS_ORIGIN, which may list several: a redirect has exactly
     * one destination, and picking the first of a list would silently send
     * people to whichever entry happened to be written first.
     */
    CONSOLE_URL: z.string().url().default("http://localhost:3000"),

    /**
     * Where providers reach this API from the public internet.
     *
     * Used to compose sign-in OAuth callbacks and the webhook URL handed over
     * when a source is connected. It cannot be derived: `PORT` is what the
     * process binds locally, which behind a load balancer or a tunnel is not
     * the address a provider will redirect or post to — and handing an operator
     * a URL that resolves to nothing is worse than asking for one, because it
     * fails at the provider hours later with no clue pointing back here.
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
     * They cannot share one: GitHub matches a redirect_uri on host and path, and
     * the two callbacks are different routes on this API — sign-in at
     * `/auth/oauth/github/callback`, a source authorization at
     * `/integrations/oauth/github/callback`. Deliberately no fallback to
     * `GITHUB_CLIENT_ID`, because a silent fallback is how the two would end up
     * sharing an app and failing at the redirect, which is a confusing failure
     * to debug from the error GitHub shows.
     */
    GITHUB_CONNECTOR_CLIENT_ID: z.string().optional(),
    GITHUB_CONNECTOR_CLIENT_SECRET: z.string().optional(),
    /**
     * Allow RFC1918 destinations for the PostgreSQL connector.
     *
     * Off by default: a SaaS replica should not pull from a tenant's LAN.
     * Self-hosted deployments that sit on the same network set this to `true`.
     */
    POSTGRES_CONNECTOR_ALLOW_PRIVATE: z.enum(["true", "false"]).optional(),

    /**
     * Connecting Slack as a source. There is no Slack sign-in provider, and
     * these still must not be reused for anything else: the Events API signing
     * secret is an app-level credential, not a tenant webhook secret.
     */
    SLACK_CONNECTOR_CLIENT_ID: z.string().optional(),
    SLACK_CONNECTOR_CLIENT_SECRET: z.string().optional(),
    SLACK_SIGNING_SECRET: z.string().optional(),

    /**
     * Reserved for connectors that are catalogued but have no event adapter yet.
     *
     * Both halves are optional. An id without a secret is treated as absent, the
     * same rule as the connectors above. Setting them does not offer Connect:
     * Microsoft Teams, Notion and Google Workspace stay unavailable until an
     * adapter can normalize their events. Google Workspace must not reuse
     * `GOOGLE_CLIENT_ID` — that pair is sign-in, and the callbacks differ.
     */
    TEAMS_CONNECTOR_CLIENT_ID: z.string().optional(),
    TEAMS_CONNECTOR_CLIENT_SECRET: z.string().optional(),
    NOTION_CONNECTOR_CLIENT_ID: z.string().optional(),
    NOTION_CONNECTOR_CLIENT_SECRET: z.string().optional(),
    GOOGLE_WORKSPACE_CONNECTOR_CLIENT_ID: z.string().optional(),
    GOOGLE_WORKSPACE_CONNECTOR_CLIENT_SECRET: z.string().optional(),

    /** Rejects webhook deliveries whose signed timestamp is outside this window. */
    WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
    /**
     * Hours the previous inbound webhook secret still verifies after rotation.
     * Providers take time to switch; a hard cut would drop deliveries in flight.
     */
    WEBHOOK_SECRET_GRACE_HOURS: z.coerce.number().int().nonnegative().default(24),
    /** Hard cap on a single ingestion body, enforced before JSON parsing. */
    MAX_EVENT_PAYLOAD_BYTES: z.coerce.number().int().positive().default(256 * 1024),
    /** Events stamped further into the future than this are rejected as clock-skewed. */
    MAX_EVENT_CLOCK_SKEW_SECONDS: z.coerce.number().int().positive().default(300),

    /**
     * Process-wide ingest ceiling, per organization per minute.
     *
     * The effective budget is `min(this, plan.eventsPerMinute)`. Enterprise
     * cannot exceed what a replica is willing to accept; a trial org cannot
     * spend the farm's full ceiling.
     */
    INGEST_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
    /**
     * Stripe Billing. Checkout and the customer portal fail closed when the
     * secret or the webhook signing secret is absent. Price IDs are required
     * only when a self-serve checkout is attempted.
     */
    STRIPE_SECRET_KEY: z.string().min(1).optional(),
    STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
    STRIPE_PRICE_STARTER_MONTH: z.string().min(1).optional(),
    STRIPE_PRICE_STARTER_YEAR: z.string().min(1).optional(),
    STRIPE_PRICE_GROWTH_MONTH: z.string().min(1).optional(),
    STRIPE_PRICE_GROWTH_YEAR: z.string().min(1).optional(),
    STRIPE_PRICE_BUSINESS_MONTH: z.string().min(1).optional(),
    STRIPE_PRICE_BUSINESS_YEAR: z.string().min(1).optional(),
    /**
     * Paid-plan trial length in days. Default 0: no trial; organisations
     * evaluate the product on the Free plan. A positive value is kept so a
     * trial can be re-enabled later without a code change.
     */
    BILLING_TRIAL_DAYS: z.coerce.number().int().nonnegative().default(0),
    /**
     * Stripe Tax (`automatic_tax[enabled]`). Default false until VAT
     * registration exists in the Stripe Tax Dashboard. When false, Checkout
     * and subscription updates omit automatic_tax. tax_id_collection and
     * billing_address_collection stay on.
     */
    BILLING_AUTOMATIC_TAX: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    /**
     * How often the worker deletes events and signals past the effective
     * retention window. Audit rows are never in that sweep.
     */
    RETENTION_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(60 * 60 * 1000),

    /**
     * Per-address quota for the endpoints that run before a credential exists:
     * sign-in, signup, verification and MFA challenge completion. Low, because a person signing in
     * does it once and a script doing it a thousand times is the case this
     * exists for.
     */
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
    /**
     * Tighter than the public auth quota. `POST /accounts` mints a tenant, so
     * even a holder of the provisioning token should not be able to flood it.
     */
    ACCOUNTS_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(5),

    /**
     * Mail. Production refuses to boot without `EMAIL_FROM` and a transport:
     * SMTP (`SMTP_HOST`) or a webhook (`EMAIL_WEBHOOK_URL`). A reset token in
     * an HTTP body is how anyone who can reach the API resets a known address.
     *
     * SMTP is Nodemailer. `EMAIL_WEBHOOK_URL` is a POST endpoint that accepts
     * `{ from, to, subject, text, html? }` — Resend, Postmark, or a worker you own.
     */
    EMAIL_FROM: z.string().email().optional(),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    /** `true` = implicit TLS (typically port 465). Unset: 465 is TLS, 587 is STARTTLS. */
    SMTP_SECURE: z.enum(["true", "false"]).optional(),
    EMAIL_WEBHOOK_URL: z.string().url().optional(),
    /**
     * Writes the last outbound message to a local dump file. Production rejects
     * the flag: a mailbox dump on a server is a pile of reset tokens.
     */
    DEV_RETURN_EMAIL_LINKS: z.enum(["true", "false"]).optional(),

    EVENT_STREAM_KEY: z.string().default("insightos:events"),
    EVENT_STREAM_GROUP: z.string().default("event-processors"),
    EVENT_STREAM_MAX_DELIVERIES: z.coerce.number().int().positive().default(5),
    /**
     * How long an unacknowledged claim is held before another consumer may
     * reclaim it. Must exceed the longest a worker may spend on one message
     * (outbound timeout × attempts × in-flight waves), or a slow delivery is
     * stolen mid-flight and processed twice.
     */
    EVENT_STREAM_VISIBILITY_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    /** Override the per-process consumer name. Tests use this to run two consumers. */
    EVENT_STREAM_CONSUMER_NAME: z.string().min(1).optional(),
    /**
     * When true, the API process runs the same `EventWorkerService` loop on
     * bootstrap. Default false: processing stays in `worker.ts`.
     *
     * Render Free has no worker plan, so production on that tier turns this on
     * for the API service after approval. A dedicated worker and this flag
     * together are safe — unique consumer names plus an atomic pending→processing
     * claim — but one consumer is enough.
     *
     * Render Free web services sleep after 15 minutes idle. The loop pauses
     * with the process; reconciliation catches up on the next request.
     */
    EMBEDDED_WORKER: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    /**
     * XREADGROUP COUNT. Bounded so a 512 MB free web service cannot load an
     * unbounded batch into memory alongside HTTP.
     */
    EVENT_STREAM_BATCH_SIZE: z.coerce.number().int().min(1).max(32).default(4),
    /**
     * How many claimed messages to process at once. Default 1: a detection
     * window is the heavy allocation, and Render Free shares 512 MB with HTTP.
     */
    EVENT_STREAM_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
    /**
     * XREADGROUP BLOCK in milliseconds. 0 means do not wait (tests). A short
     * positive block yields the event loop and keeps SIGTERM shutdown bounded
     * by this value plus the in-flight item.
     */
    EVENT_STREAM_BLOCK_MS: z.coerce.number().int().min(0).max(10_000).default(1_000),
    /**
     * How often a running worker (embedded or dedicated) re-enqueues DB rows
     * that are still pending and missing from the stream. PEL reclaim itself
     * happens on every drain via XAUTOCLAIM.
     */
    EVENT_WORKER_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),
    /**
     * Age after which a still-pending DB event is treated as missing from the
     * stream (XADD failed, or Redis restarted without persistence).
     */
    EVENT_WORKER_STALE_PENDING_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),
    /** Max DB rows re-enqueued in one reconciliation pass. */
    EVENT_WORKER_RECONCILE_BATCH: z.coerce.number().int().min(1).max(100).default(16),
    /** Per outbound POST. A hung Slack URL must not stall the worker loop. */
    OUTBOUND_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
    /** Concurrent outbound deliveries per announce() call. */
    OUTBOUND_MAX_IN_FLIGHT: z.coerce.number().int().positive().default(4),

    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),

    /**
     * Local AI assistant (Phase 1 PoC).
     *
     * `LLM_ENABLED=false` keeps the AI endpoints registered but makes every
     * request fail fast with `dependency_unavailable`, so a deployment that
     * ships without an LLM returns an explicit "not configured" instead of a
     * long hanging request that eventually times out against localhost:11434.
     * `AI_DETERMINISTIC_FALLBACK=true` (off by default) is the opt-in that
     * replaces that 503 with the no-LLM responder.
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
     * When true, `POST /ai/chat` answers through `DeterministicResponder` if
     * the LLM is disabled or unavailable at the start of a turn (transport
     * error, timeout, HTTP 5xx or 429). Default false: behaviour is identical
     * to today — disabled/unreachable LLM remains 503. Never enable in Render
     * from this change; the flag is an operator opt-in after review.
     */
    AI_DETERMINISTIC_FALLBACK: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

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
        code: "custom",
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required when PERSISTENCE_DRIVER=postgres",
      });
    }
    if (env.STREAM_DRIVER === "redis" && !env.REDIS_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["REDIS_URL"],
        message: "REDIS_URL is required when STREAM_DRIVER=redis",
      });
    }
    // Checked whenever present, in every environment: a key of the wrong length
    // fails inside the cipher at the moment a credential is written, which is
    // the worst possible time to discover it.
    if (env.ENCRYPTION_KEY !== undefined && decodedKeyLength(env.ENCRYPTION_KEY) !== 32) {
      ctx.addIssue({
        code: "custom",
        path: ["ENCRYPTION_KEY"],
        message: "must be 32 bytes, base64-encoded (generate with: openssl rand -base64 32)",
      });
    }
    if (env.SMTP_USER && !env.SMTP_PASS) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_PASS"],
        message: "SMTP_PASS is required when SMTP_USER is set",
      });
    }

    if (env.NODE_ENV === "production") {
      // Integration credentials are stored encrypted, so a production deployment
      // without a key can either refuse to boot or silently keep secrets in
      // plaintext. It refuses.
      if (!env.ENCRYPTION_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["ENCRYPTION_KEY"],
          message: "ENCRYPTION_KEY is required in production to encrypt stored credentials",
        });
      }
      if (!env.JWT_SECRET || !env.JWT_REFRESH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_SECRET"],
          message: "JWT_SECRET and JWT_REFRESH_SECRET are required in production",
        });
      }
      if (env.JWT_SECRET && env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_REFRESH_SECRET"],
          message: "refresh secret must differ from the access secret",
        });
      }
      if (env.DEV_RETURN_EMAIL_LINKS === "true") {
        ctx.addIssue({
          code: "custom",
          path: ["DEV_RETURN_EMAIL_LINKS"],
          message: "DEV_RETURN_EMAIL_LINKS is refused in production",
        });
      }
      if (!env.EMAIL_FROM) {
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_FROM"],
          message: "EMAIL_FROM is required in production so reset and verification mail can be sent",
        });
      }
      if (!env.SMTP_HOST && !env.EMAIL_WEBHOOK_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["SMTP_HOST"],
          message:
            "SMTP_HOST or EMAIL_WEBHOOK_URL is required in production; the API never returns one-time tokens in HTTP",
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
