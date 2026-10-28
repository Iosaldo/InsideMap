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
    expect(config.EMBEDDED_WORKER).toBe(false);
    expect(config.EVENT_STREAM_BATCH_SIZE).toBe(4);
    expect(config.EVENT_STREAM_CONCURRENCY).toBe(1);
    expect(config.EVENT_STREAM_BLOCK_MS).toBe(1_000);
    expect(config.EVENT_WORKER_RECONCILE_INTERVAL_MS).toBe(300_000);
    expect(config.EVENT_WORKER_STALE_PENDING_MS).toBe(300_000);
    expect(config.EVENT_WORKER_RECONCILE_BATCH).toBe(16);
    expect(config.AI_DETERMINISTIC_FALLBACK).toBe(false);
    expect(config.LLM_ENABLED).toBe(false);
  });

  it("parses AI_DETERMINISTIC_FALLBACK=true", () => {
    const config = loadConfiguration({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "memory",
      AI_DETERMINISTIC_FALLBACK: "true",
    });
    expect(config.AI_DETERMINISTIC_FALLBACK).toBe(true);
  });

  it("refuses AI_DETERMINISTIC_FALLBACK values that are not true or false", () => {
    expect(() =>
      loadConfiguration({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        AI_DETERMINISTIC_FALLBACK: "yes",
      }),
    ).toThrow(/AI_DETERMINISTIC_FALLBACK/);
  });

  it("parses EMBEDDED_WORKER=true", () => {
    const config = loadConfiguration({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "memory",
      EMBEDDED_WORKER: "true",
    });
    expect(config.EMBEDDED_WORKER).toBe(true);
  });

  it("refuses EMBEDDED_WORKER values that are not true or false", () => {
    expect(() =>
      loadConfiguration({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        EMBEDDED_WORKER: "yes",
      }),
    ).toThrow(/EMBEDDED_WORKER/);
  });

  it("refuses a batch size above the memory cap", () => {
    expect(() =>
      loadConfiguration({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        EVENT_STREAM_BATCH_SIZE: "64",
      }),
    ).toThrow(/EVENT_STREAM_BATCH_SIZE/);
  });

  it("refuses concurrency above the memory cap", () => {
    expect(() =>
      loadConfiguration({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        EVENT_STREAM_CONCURRENCY: "8",
      }),
    ).toThrow(/EVENT_STREAM_CONCURRENCY/);
  });
});
