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
    REDIS_URL: z.string().url().optional(),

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
    if (env.NODE_ENV === "production") {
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
