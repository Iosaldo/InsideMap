import { describe, expect, it } from "vitest";

import { loadConfiguration } from "./configuration";

const PRODUCTION_BASE: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  PERSISTENCE_DRIVER: "memory",
  STREAM_DRIVER: "memory",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  JWT_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
};

describe("loadConfiguration", () => {
  it("refuses production without a mailer", () => {
    expect(() => loadConfiguration(PRODUCTION_BASE)).toThrow(/EMAIL_FROM/);
  });

  it("refuses DEV_RETURN_EMAIL_LINKS in production", () => {
    expect(() =>
      loadConfiguration({
        ...PRODUCTION_BASE,
        EMAIL_FROM: "ops@insidemap.example",
        EMAIL_WEBHOOK_URL: "https://mail.example/send",
        DEV_RETURN_EMAIL_LINKS: "true",
      }),
    ).toThrow(/DEV_RETURN_EMAIL_LINKS/);
  });

  it("refuses production with a from-address but no transport", () => {
    expect(() =>
      loadConfiguration({
        ...PRODUCTION_BASE,
        EMAIL_FROM: "ops@insidemap.example",
      }),
    ).toThrow(/SMTP_HOST/);
  });

  it("boots production when SMTP is configured", () => {
    const config = loadConfiguration({
      ...PRODUCTION_BASE,
      EMAIL_FROM: "ops@insidemap.example",
      SMTP_HOST: "smtp.example.com",
      SMTP_USER: "ops@insidemap.example",
      SMTP_PASS: "not-a-real-password",
    });

    expect(config.SMTP_HOST).toBe("smtp.example.com");
    expect(config.SMTP_PORT).toBe(587);
    expect(config.EMAIL_WEBHOOK_URL).toBeUndefined();
  });

  it("boots production when a mail webhook is configured", () => {
    const config = loadConfiguration({
      ...PRODUCTION_BASE,
      EMAIL_FROM: "ops@insidemap.example",
      EMAIL_WEBHOOK_URL: "https://mail.example/send",
    });

    expect(config.EMAIL_FROM).toBe("ops@insidemap.example");
    expect(config.EMAIL_WEBHOOK_URL).toBe("https://mail.example/send");
  });

  it("refuses SMTP_USER without SMTP_PASS", () => {
    expect(() =>
      loadConfiguration({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        SMTP_HOST: "smtp.example.com",
        SMTP_USER: "ops@insidemap.example",
      }),
    ).toThrow(/SMTP_PASS/);
  });

  it("lets test boot without a mailer", () => {
    const config = loadConfiguration({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "memory",
    });

    expect(config.NODE_ENV).toBe("test");
    expect(config.SMTP_HOST).toBeUndefined();
    expect(config.EMAIL_WEBHOOK_URL).toBeUndefined();
    expect(config.WEBHOOK_SECRET_GRACE_HOURS).toBe(24);
    expect(config.EVENT_STREAM_VISIBILITY_TIMEOUT_MS).toBe(120_000);
    expect(config.OUTBOUND_TIMEOUT_MS).toBe(5_000);
    expect(config.OUTBOUND_MAX_IN_FLIGHT).toBe(4);
    expect(config.LLM_ENABLED).toBe(false);
    expect(config.RAG_ENABLED).toBe(false);
    expect(config.ML_ENABLED).toBe(false);
    expect(config.LANGFUSE_ENABLED).toBe(false);
    expect(config.AI_SCHEDULER_ENABLED).toBe(false);
    expect(config.AI_PII_REDACTION_ENABLED).toBe(true);
    expect(config.AI_BLOCK_INJECTION).toBe(true);
    expect(config.AI_RATE_LIMIT_PER_MINUTE).toBe(20);
  });
});
