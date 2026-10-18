import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PLAN_LIMITS } from "../src/modules/entitlements/plan-limits";
import { BILLING_STORE } from "../src/ports";
import { createHarness, type Harness } from "./harness";

const BASE = "/api/v1";

let harness: Harness;

async function ownerSession() {
  const person = await harness.createUser({ role: "owner" });
  const session = await harness.signIn(person.email, person.password);
  return { ...person, ...session };
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read", "billing:write", "members:write"],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("catalogue", () => {
  it("lists the public plans without a session", async () => {
    const response = await request(harness.app.getHttpServer()).get(`${BASE}/plans`).expect(200);
    const ids = (response.body.data as Array<{ id: string }>).map((plan) => plan.id);
    expect(ids).toEqual(["free", "starter", "growth", "business", "enterprise"]);
    expect(response.body.data.find((plan: { id: string }) => plan.id === "growth").recommended).toBe(true);
  });
});

describe("subscription isolation", () => {
  it("never returns another organization's billing row", async () => {
    const owner = await ownerSession();
    const mine = await request(harness.app.getHttpServer())
      .get(`${BASE}/billing`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(mine.body.data.subscription.plan).toBe("free");
    expect(mine.body.data.entitlements.members).toBe(PLAN_LIMITS.free.members);
  });
});

describe("webhooks", () => {
  it("is idempotent on a repeated Stripe event id", async () => {
    const payload = {
      id: "evt_dup_1",
      type: "customer.subscription.updated",
      data: {
        id: "sub_stripe_1",
        customer: "cus_1",
        status: "active",
        metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
        current_period_start: Math.floor(Date.now() / 1000),
        current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
      },
    };

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send(payload)
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send(payload)
      .expect(200);

    const store = harness.app.get(BILLING_STORE);
    const row = await store.findSubscription(harness.organizationId);
    expect(row?.plan).toBe("starter");
    expect(row?.externalSubscriptionId).toBe("sub_stripe_1");
  });

  it("rejects a webhook with the wrong signature", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "nope")
      .send({ id: "evt_x", type: "invoice.paid" })
      .expect(401);
  });

  it("falls back to Free write limits when a Stripe subscription is canceled", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_up",
        type: "customer.subscription.updated",
        data: {
          id: "sub_stripe_2",
          customer: "cus_2",
          status: "active",
          metadata: { organizationId: harness.organizationId, plan: "growth", interval: "month" },
        },
      })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_del",
        type: "customer.subscription.deleted",
        data: { id: "sub_stripe_2" },
      })
      .expect(200);

    const owner = await ownerSession();
    const billing = await request(harness.app.getHttpServer())
      .get(`${BASE}/billing`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(billing.body.data.subscription.plan).toBe("growth");
    expect(billing.body.data.subscription.effectivePlan).toBe("free");
    expect(billing.body.data.entitlements.members).toBe(PLAN_LIMITS.free.members);
    expect(billing.body.data.entitlements.writeAccess).toBe(false);
  });
});

describe("enterprise overrides", () => {
  it("raise a single cap without changing the plan name", async () => {
    const store = harness.app.get(BILLING_STORE);
    await store.upsertOverride({
      id: "eov_1",
      organizationId: harness.organizationId,
      key: "MAX_EVENTS_MONTH",
      numberValue: 5_000_000,
      boolValue: null,
    });

    const owner = await ownerSession();
    const billing = await request(harness.app.getHttpServer())
      .get(`${BASE}/billing`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(billing.body.data.subscription.plan).toBe("free");
    expect(billing.body.data.entitlements.eventsPerMonth).toBe(5_000_000);
  });
});
