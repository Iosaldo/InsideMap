import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Public routes that used to have no limiter: refresh, OAuth start, provisioning.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("POST /auth/refresh", () => {
  it("stops a flood", async () => {
    let limited = false;
    for (let i = 0; i < 30; i += 1) {
      const response = await request(harness.app.getHttpServer())
        .post(`${BASE}/auth/refresh`)
        .send({ refreshToken: "not-a-real-token" });
      if (response.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited).toBe(true);
  });
});

describe("GET /auth/oauth/:provider", () => {
  it("stops a flood of OAuth starts", async () => {
    let limited = false;
    for (let i = 0; i < 30; i += 1) {
      const response = await request(harness.app.getHttpServer()).get(`${BASE}/auth/oauth/github`);
      if (response.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited).toBe(true);
  });
});

describe("POST /accounts", () => {
  it("applies a tighter IP bucket than public auth", async () => {
    let limited = false;
    for (let i = 0; i < 12; i += 1) {
      const response = await request(harness.app.getHttpServer())
        .post(`${BASE}/accounts`)
        .set("x-provisioning-token", harness.provisioningToken ?? "")
        .send({
          name: `Tenant ${i}`,
          owner: {
            name: "Dana Whitfield",
            email: `owner${i}-${Date.now()}@fabrikam.test`,
            password: "correct-horse-battery-staple",
          },
        });
      if (response.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited).toBe(true);
  });
});
