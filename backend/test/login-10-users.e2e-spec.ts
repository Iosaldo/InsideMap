import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Concurrent logins against the real auth stack.
 *
 * A load smoke: N distinct people present valid credentials at once. It prints
 * a machine-readable report (wall clock + per-request latency) for the write-up.
 */

const BASE = "/api/v1";
const CONCURRENT = 20;
const ROLES = ["owner", "admin", "operator", "viewer"] as const;

let harness: Harness;

beforeAll(async () => {
  harness = await createHarness({
    env: { AUTH_RATE_LIMIT_PER_MINUTE: "200" },
  });
});

afterAll(async () => {
  await harness.close();
});

describe("concurrent logins", () => {
  it("issues a session for each of twenty people at once", async () => {
    const people = await Promise.all(
      Array.from({ length: CONCURRENT }, (_, index) => {
        const role = ROLES[index % ROLES.length]!;
        return harness
          .createUser({
            email: `login-load-${index + 1}@example.test`,
            role,
          })
          .then((person) => ({ ...person, role }));
      }),
    );

    const wallStart = performance.now();
    const rows = await Promise.all(
      people.map(async (person, index) => {
        const started = performance.now();
        const response = await request(harness.app.getHttpServer())
          .post(`${BASE}/auth/login`)
          .send({ email: person.email, password: person.password });
        const ms = Math.round(performance.now() - started);
        const token = response.body?.data?.accessToken;
        return {
          n: index + 1,
          email: person.email,
          role: person.role,
          status: response.status,
          ok: response.status === 200 && typeof token === "string" && token.length > 0,
          ms,
          code: response.body?.error?.code ?? null,
        };
      }),
    );
    const wallMs = Math.round(performance.now() - wallStart);

    const latencies = rows.map((row) => row.ms).sort((a, b) => a - b);
    const report = {
      at: new Date().toISOString(),
      concurrent: CONCURRENT,
      threadpool: Number(process.env.UV_THREADPOOL_SIZE ?? 4),
      wallMs,
      ok: rows.filter((row) => row.ok).length,
      failed: rows.filter((row) => !row.ok).length,
      minMs: latencies[0] ?? 0,
      maxMs: latencies[latencies.length - 1] ?? 0,
      meanMs: Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length),
      p50Ms: latencies[Math.floor((latencies.length - 1) * 0.5)] ?? 0,
      p95Ms: latencies[Math.floor((latencies.length - 1) * 0.95)] ?? 0,
      rows,
    };

    // Machine-readable line the reporter and the write-up both scrape.
    // eslint-disable-next-line no-console -- scraped by the load-test reporter
    console.log(`LOGIN_LOAD_REPORT ${JSON.stringify(report)}`);

    expect(report.failed).toBe(0);
    expect(report.ok).toBe(CONCURRENT);
  });
});
