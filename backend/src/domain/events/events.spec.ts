import { describe, expect, it } from "vitest";

import { GenericWebhookAdapter } from "./adapters/generic.adapter";
import { GitHubAdapter } from "./adapters/github.adapter";
import { SlackAdapter } from "./adapters/slack.adapter";
import { StripeAdapter } from "./adapters/stripe.adapter";
import {
  inferOutcome,
  NormalizationError,
  SourceAdapterRegistry,
} from "./adapters/source-adapter";
import { deriveIdempotencyKey, stableStringify } from "./idempotency";
import { coerceTimestamp, redactSensitive } from "./payload";
import { CANONICAL_SCHEMA_VERSION, type NormalizedEvent } from "./canonical-event";

describe("coerceTimestamp", () => {
  it("distinguishes epoch seconds from epoch milliseconds", () => {
    const ms = Date.UTC(2026, 2, 1);
    expect(coerceTimestamp(ms)).toBe(ms);
    expect(coerceTimestamp(Math.floor(ms / 1000))).toBe(ms);
  });

  it("reads numeric strings as Unix time, not as dates", () => {
    // `Date.parse("1738000000")` yields a year, not an instant — the exact trap
    // this function exists to avoid.
    expect(coerceTimestamp("1772000000")).toBe(1772000000 * 1000);
    expect(coerceTimestamp("1772000000.123456")).toBeCloseTo(1772000000123, -1);
  });

  it("parses ISO-8601", () => {
    expect(coerceTimestamp("2026-03-01T00:00:00.000Z")).toBe(Date.UTC(2026, 2, 1));
  });

  it("rejects nonsense rather than guessing", () => {
    for (const value of ["", "not-a-date", null, undefined, {}, [], Number.NaN, -1, 0]) {
      expect(coerceTimestamp(value)).toBeNull();
    }
  });
});

describe("redactSensitive", () => {
  it("removes secret-bearing keys at any depth", () => {
    const redacted = redactSensitive({
      amount: 100,
      customer: { email: "a@b.com", api_key: "sk_live_123", nested: { password: "hunter2" } },
    }) as Record<string, any>;

    expect(redacted.amount).toBe(100);
    expect(redacted.customer.email).toBe("[redacted]");
    expect(redacted.customer.api_key).toBe("[redacted]");
    expect(redacted.customer.nested.password).toBe("[redacted]");
  });

  it("drops identity fields unless an adapter retains them", () => {
    const redacted = redactSensitive({
      id: "pi_1",
      receipt_email: "payer@example.com",
      billing_details: { name: "Ada", email: "ada@example.com" },
    }) as Record<string, unknown>;

    expect(redacted.id).toBe("pi_1");
    expect(redacted.receipt_email).toBe("[redacted]");
    expect(redacted.billing_details).toBe("[redacted]");
  });

  it("redacts the whole subtree under a sensitive key", () => {
    // `tokens` matches the secret pattern, so its contents are removed wholesale
    // rather than walked into. Erring toward over-redaction is the right bias:
    // the cost of losing a payload field is a worse debugging experience, and
    // the cost of keeping one is a credential in the database.
    const redacted = redactSensitive({ tokens: [{ value: "abc" }] }) as Record<string, any>;
    expect(redacted.tokens).toBe("[redacted]");
  });

  it("walks arrays under keys that are not sensitive", () => {
    const redacted = redactSensitive({
      items: [{ sku: "A", password: "hunter2" }, { sku: "B" }],
    }) as Record<string, any>;

    expect(redacted.items[0].sku).toBe("A");
    expect(redacted.items[0].password).toBe("[redacted]");
    expect(redacted.items[1].sku).toBe("B");
  });

  it("terminates on deeply nested input", () => {
    let payload: Record<string, unknown> = { value: 1 };
    for (let i = 0; i < 200; i += 1) payload = { nested: payload };

    expect(() => redactSensitive(payload)).not.toThrow();
  });
});

describe("stableStringify", () => {
  it("is independent of key insertion order", () => {
    expect(stableStringify({ a: 1, b: { c: 2, d: 3 } })).toBe(
      stableStringify({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });

  it("preserves array order, which is meaningful", () => {
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
  });
});

describe("deriveIdempotencyKey", () => {
  const base: NormalizedEvent = {
    sourceEventId: "evt_1",
    source: "stripe",
    eventType: "payment.completed",
    entityType: "payment",
    entityId: "pi_1",
    timestamp: 1_772_000_000_000,
    correlationId: "corr",
    outcome: "success",
    severity: "info",
    durationMs: null,
    message: "",
    payload: { a: 1 },
    metadata: {},
  };

  it("uses the source event id when one is present", () => {
    const key = deriveIdempotencyKey("org_1", base);
    expect(key.basis).toBe("source-event-id");
    expect(key.value).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable across payload re-serialisation when the id is present", () => {
    const first = deriveIdempotencyKey("org_1", base);
    const second = deriveIdempotencyKey("org_1", { ...base, payload: { a: 1, extra: true } });
    expect(first.value).toBe(second.value);
  });

  it("scopes the key to the organization", () => {
    // Two tenants receiving the same provider event must not collide, or one
    // tenant's delivery would suppress the other's.
    expect(deriveIdempotencyKey("org_1", base).value).not.toBe(
      deriveIdempotencyKey("org_2", base).value,
    );
  });

  it("scopes the key to the source", () => {
    expect(deriveIdempotencyKey("org_1", base).value).not.toBe(
      deriveIdempotencyKey("org_1", { ...base, source: "github" }).value,
    );
  });

  it("falls back to a content digest when no source id exists", () => {
    const withoutId = { ...base, sourceEventId: "" };
    const key = deriveIdempotencyKey("org_1", withoutId);

    expect(key.basis).toBe("content-digest");
    // Identical content collapses; different content does not.
    expect(deriveIdempotencyKey("org_1", withoutId).value).toBe(key.value);
    expect(deriveIdempotencyKey("org_1", { ...withoutId, payload: { a: 2 } }).value).not.toBe(
      key.value,
    );
  });
});

describe("inferOutcome", () => {
  it("recognises snake_case and dotted status tokens", () => {
    // Regression: `_` is a regex word character, so a `\bfailed\b` pattern does
    // not match `payment_failed` — the most common spelling providers use.
    expect(inferOutcome(["payment_failed"])).toBe("failure");
    expect(inferOutcome(["check_run.failure"])).toBe("failure");
    expect(inferOutcome(["timed_out"])).toBe("timeout");
    expect(inferOutcome(["rate_limited"])).toBe("degraded");
    expect(inferOutcome(["job_retrying"])).toBe("retry");
    expect(inferOutcome(["payment_succeeded"])).toBe("success");
  });

  it("prefers the more specific classification", () => {
    // A timeout is a kind of failure; reporting it as one loses the remediation.
    expect(inferOutcome(["request_timed_out_and_failed"])).toBe("timeout");
  });

  it("falls back when nothing matches", () => {
    expect(inferOutcome(["something.unrecognised"])).toBe("success");
    expect(inferOutcome([null, undefined])).toBe("success");
  });
});

describe("source adapters", () => {
  it("normalizes a Stripe event", () => {
    const event = new StripeAdapter().normalize({
      body: {
        id: "evt_123",
        type: "payment_intent.payment_failed",
        created: 1_772_000_000,
        data: { object: { id: "pi_1", object: "payment_intent", status: "requires_payment_method" } },
      },
      headers: {},
    });

    expect(event.sourceEventId).toBe("evt_123");
    expect(event.eventType).toBe("payment_intent.payment_failed");
    expect(event.outcome).toBe("failure");
    expect(event.severity).toBe("error");
    expect(event.timestamp).toBe(1_772_000_000_000);
    expect(event.entityId).toBe("pi_1");
  });

  it("normalizes invoice.payment_failed as a business failure and accepts it", () => {
    // The last dotted segment is `payment_failed`, which detectors must see as
    // a failure. That must not be confused with the pipeline rejecting the
    // delivery: the adapter accepts the event.
    const event = new StripeAdapter().normalize({
      body: {
        id: "evt_inv_failed",
        type: "invoice.payment_failed",
        created: 1_772_000_000,
        data: { object: { id: "in_1", object: "invoice", status: "open" } },
      },
      headers: {},
    });

    expect(event.source).toBe("stripe");
    expect(event.eventType).toBe("invoice.payment_failed");
    expect(event.outcome).toBe("failure");
    expect(event.severity).toBe("error");
    expect(event.entityType).toBe("invoice");
    expect(event.entityId).toBe("in_1");
  });

  it("rejects a Stripe body missing its envelope", () => {
    expect(() => new StripeAdapter().normalize({ body: { type: "x" }, headers: {} })).toThrow(
      NormalizationError,
    );
  });

  it("normalizes a GitHub delivery, taking identity from headers", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        action: "completed",
        workflow_run: {
          id: 42,
          conclusion: "failure",
          run_started_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:05:00Z",
          head_sha: "abc123",
          head_branch: "main",
          name: "CI",
        },
        repository: { full_name: "acme/api", default_branch: "main" },
      },
      headers: { "x-github-event": "workflow_run", "x-github-delivery": "d-1" },
    });

    expect(event.sourceEventId).toBe("d-1");
    expect(event.eventType).toBe("workflow_run.completed");
    expect(event.outcome).toBe("failure");
    // Numeric ids must survive as strings.
    expect(event.entityId).toBe("42");
    expect(event.durationMs).toBe(5 * 60_000);
    expect(event.metadata.timestampSource).toBe("payload");
    expect(event.metadata.ref).toBe("main");
    expect(event.metadata.refType).toBe("branch");
    expect(event.metadata.defaultBranch).toBe("main");
  });

  it("records a push ref without the refs/heads/ prefix", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        ref: "refs/heads/feature-x",
        after: "abc",
        head_commit: { message: "wip", timestamp: "2026-03-01T00:00:00Z" },
        repository: { full_name: "acme/api", default_branch: "main" },
      },
      headers: { "x-github-event": "push", "x-github-delivery": "d-push" },
    });

    expect(event.metadata.ref).toBe("feature-x");
    expect(event.metadata.refType).toBe("branch");
    expect(event.outcome).toBe("success");
  });

  it("records a tag push as refType tag", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        ref: "refs/tags/v1.2.0",
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "push", "x-github-delivery": "d-tag" },
    });

    expect(event.metadata.ref).toBe("v1.2.0");
    expect(event.metadata.refType).toBe("tag");
  });

  it("records pull request head and base refs", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        action: "opened",
        pull_request: { head: { ref: "feature-x" }, base: { ref: "main" } },
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "pull_request", "x-github-delivery": "d-pr" },
    });

    expect(event.metadata.ref).toBe("feature-x");
    expect(event.metadata.baseRef).toBe("main");
    expect(event.metadata.refType).toBe("branch");
  });

  it("records check_run and deployment_status head refs", () => {
    const check = new GitHubAdapter().normalize({
      body: {
        action: "completed",
        check_run: { id: 9, conclusion: "success", check_suite: { head_branch: "release" } },
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "check_run", "x-github-delivery": "d-check" },
    });
    expect(check.metadata.ref).toBe("release");

    const deploy = new GitHubAdapter().normalize({
      body: {
        deployment_status: { state: "success" },
        deployment: { ref: "refs/heads/main" },
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "deployment_status", "x-github-delivery": "d-deploy" },
    });
    expect(deploy.metadata.ref).toBe("main");
    expect(deploy.outcome).toBe("success");
  });

  it("normalizes create and delete as neutral lifecycle events", () => {
    const created = new GitHubAdapter().normalize({
      body: {
        ref: "feature-x",
        ref_type: "branch",
        repository: { full_name: "acme/api", default_branch: "main" },
      },
      headers: { "x-github-event": "create", "x-github-delivery": "d-create" },
    });

    expect(created.eventType).toBe("create.branch");
    expect(created.entityType).toBe("branch");
    expect(created.entityId).toBe("feature-x");
    expect(created.outcome).toBe("neutral");
    expect(created.severity).toBe("info");
    expect(created.metadata.ref).toBe("feature-x");
    expect(created.message).toBe("Branch feature-x created");

    const deleted = new GitHubAdapter().normalize({
      body: { ref: "v1.0.0", ref_type: "tag", repository: { full_name: "acme/api" } },
      headers: { "x-github-event": "delete", "x-github-delivery": "d-delete" },
    });

    expect(deleted.eventType).toBe("delete.tag");
    expect(deleted.entityType).toBe("tag");
    expect(deleted.outcome).toBe("neutral");
    expect(deleted.message).toBe("Tag v1.0.0 deleted");
  });

  it("records when a GitHub timestamp had to be substituted", () => {
    const event = new GitHubAdapter().normalize({
      body: { action: "created", repository: { full_name: "acme/api" } },
      headers: { "x-github-event": "star", "x-github-delivery": "d-2" },
    });

    expect(event.metadata.timestampSource).toBe("delivery-time");
  });

  it("rejects a GitHub delivery with no headers", () => {
    expect(() => new GitHubAdapter().normalize({ body: {}, headers: {} })).toThrow(
      NormalizationError,
    );
  });

  it("uses canonical schema v2 so actor classification is a first-class field", () => {
    expect(CANONICAL_SCHEMA_VERSION).toBe(2);
  });

  it("classifies a Copilot pull request and extracts PR metadata", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        action: "opened",
        sender: { login: "copilot-swe-agent[bot]", type: "Bot" },
        pull_request: {
          id: 99,
          number: 7,
          title: "Add login",
          merged: false,
          html_url: "https://github.com/acme/api/pull/7",
          user: { login: "copilot-swe-agent[bot]", type: "Bot" },
          base: { ref: "main" },
          head: { sha: "abc123" },
          merge_commit_sha: null,
        },
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "pull_request", "x-github-delivery": "d-pr-1" },
    });

    expect(event.eventType).toBe("pull_request.opened");
    expect(event.actorType).toBe("ai_agent");
    expect(event.ai?.actorIsAgent).toBe(true);
    expect(event.correlationId).toBe("abc123");
    expect(event.metadata.pr).toMatchObject({ number: 7, base: "main", headSha: "abc123" });
  });

  it("extracts a human review", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        action: "submitted",
        sender: { login: "ada", type: "User" },
        review: { state: "approved", user: { login: "ada", type: "User" } },
        pull_request: { id: 99, number: 7, user: { login: "copilot-swe-agent[bot]", type: "Bot" } },
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "pull_request_review", "x-github-delivery": "d-rev-1" },
    });

    expect(event.eventType).toBe("pull_request_review.submitted");
    expect(event.actorType).toBe("human");
    expect(event.metadata.review).toMatchObject({ state: "approved", user: { login: "ada" } });
  });

  it("correlates deployment_status by sha", () => {
    const event = new GitHubAdapter().normalize({
      body: {
        deployment: { id: 1, sha: "deadbeef" },
        deployment_status: { state: "success" },
        repository: { full_name: "acme/api" },
      },
      headers: { "x-github-event": "deployment_status", "x-github-delivery": "d-dep-1" },
    });

    expect(event.correlationId).toBe("deadbeef");
    expect(event.actorType).toBe("unknown");
  });

  it("normalizes a Slack event and rejects the handshake", () => {
    const event = new SlackAdapter().normalize({
      body: {
        type: "event_callback",
        event_id: "Ev1",
        event_time: 1_772_000_000,
        team_id: "T1",
        event: { type: "message", ts: "1772000000.000100", channel: "C1", text: "hi" },
      },
      headers: {},
    });

    expect(event.sourceEventId).toBe("Ev1");
    expect(event.eventType).toBe("message");
    expect(event.entityId).toBe("C1");
    expect(event.message).toBe("message");
    expect(JSON.stringify(event.payload)).not.toContain("hi");

    expect(() =>
      new SlackAdapter().normalize({ body: { type: "url_verification" }, headers: {} }),
    ).toThrow(NormalizationError);
  });

  it("rejects unknown fields on the first-party envelope", () => {
    // Strict on our own contract: a typo must be reported, not silently dropped.
    expect(() =>
      new GenericWebhookAdapter().normalize({
        body: {
          source: "svc",
          eventType: "a.b",
          timestamp: 1_772_000_000,
          evenType: "typo",
        },
        headers: {},
      }),
    ).toThrow(NormalizationError);
  });

  it("resolves adapters case-insensitively and refuses duplicates", () => {
    const registry = new SourceAdapterRegistry([new StripeAdapter()]);

    expect(registry.resolve("STRIPE")).toBeInstanceOf(StripeAdapter);
    expect(registry.resolve("unknown")).toBeNull();
    expect(() => registry.register(new StripeAdapter())).toThrow();
  });
});
