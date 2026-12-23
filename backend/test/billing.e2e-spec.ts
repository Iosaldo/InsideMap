import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PLAN_LIMITS } from "../src/modules/entitlements/plan-limits";
import { BILLING_STORE, EMAIL_SENDER, type EmailSender } from "../src/ports";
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

  it("emails the owner when a payment fails", async () => {
    const owner = await ownerSession();
    const post = (payload: object) =>
      request(harness.app.getHttpServer())
        .post(`${BASE}/billing/webhooks/stripe`)
        .set("stripe-signature", "whsec_test")
        .send(payload)
        .expect(200);

    await post({
      id: "evt_mail_sub",
      type: "customer.subscription.updated",
      data: {
        id: "sub_mail_1",
        customer: "cus_mail",
        status: "active",
        metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
      },
    });
    await post({ id: "evt_mail_fail", type: "invoice.payment_failed", data: { id: "in_1", subscription: "sub_mail_1" } });

    const mail = harness.app.get<EmailSender>(EMAIL_SENDER).lastSent();
    expect(mail?.to).toBe(owner.email);
    expect(mail?.subject).toBe("Your InsideMap payment failed");
    expect(mail?.body).toContain("/settings/billing");
  });

  it("rejects a webhook with the wrong signature", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "nope")
      .send({ id: "evt_x", type: "invoice.paid" })
      .expect(401);
  });

  it("releases the event id when processing fails so Stripe can retry", async () => {
    const store = harness.app.get(BILLING_STORE);
    const original = store.upsertSubscription.bind(store);
    let failOnce = true;
    store.upsertSubscription = async (record: Parameters<typeof original>[0]) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("simulated processor failure");
      }
      return original(record);
    };

    const payload = {
      id: "evt_retry_1",
      type: "customer.subscription.updated",
      created: 1_700_000_100,
      data: {
        id: "sub_retry_1",
        customer: "cus_retry",
        status: "active",
        metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
      },
    };

    try {
      await request(harness.app.getHttpServer())
        .post(`${BASE}/billing/webhooks/stripe`)
        .set("stripe-signature", "whsec_test")
        .send(payload)
        .expect(500);

      const mid = await store.findSubscription(harness.organizationId);
      expect(mid?.externalSubscriptionId).not.toBe("sub_retry_1");

      await request(harness.app.getHttpServer())
        .post(`${BASE}/billing/webhooks/stripe`)
        .set("stripe-signature", "whsec_test")
        .send(payload)
        .expect(200);

      const row = await store.findSubscription(harness.organizationId);
      expect(row?.plan).toBe("starter");
      expect(row?.externalSubscriptionId).toBe("sub_retry_1");
      expect(row?.lastStripeEventCreated).toBe(1_700_000_100);
    } finally {
      store.upsertSubscription = original;
    }
  });

  it("ignores an older Stripe event so out-of-order deliveries cannot rewind state", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_newer",
        type: "customer.subscription.updated",
        created: 2_000,
        data: {
          id: "sub_order_1",
          customer: "cus_order",
          status: "active",
          metadata: { organizationId: harness.organizationId, plan: "growth", interval: "month" },
        },
      })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_older",
        type: "customer.subscription.updated",
        created: 1_000,
        data: {
          id: "sub_order_1",
          customer: "cus_order",
          status: "canceled",
          metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
        },
      })
      .expect(200);

    const store = harness.app.get(BILLING_STORE);
    const row = await store.findSubscription(harness.organizationId);
    expect(row?.plan).toBe("growth");
    expect(row?.status).toBe("active");
    expect(row?.lastStripeEventCreated).toBe(2_000);
  });

  it("accepts trial_will_end, payment_action_required and checkout.session.expired", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_sub_live",
        type: "customer.subscription.updated",
        created: 3_000,
        data: {
          id: "sub_extra_1",
          customer: "cus_extra",
          status: "active",
          metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
        },
      })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_trial_end",
        type: "customer.subscription.trial_will_end",
        created: 3_100,
        data: {
          id: "sub_extra_1",
          status: "trialing",
          trial_end: 3_200,
          metadata: { organizationId: harness.organizationId },
        },
      })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_3ds",
        type: "invoice.payment_action_required",
        created: 3_200,
        data: {
          id: "in_3ds",
          subscription: "sub_extra_1",
          customer: "cus_extra",
        },
      })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_expired",
        type: "checkout.session.expired",
        created: 3_300,
        data: {
          id: "cs_expired",
          metadata: { organizationId: harness.organizationId, plan: "starter" },
          client_reference_id: harness.organizationId,
        },
      })
      .expect(200);

    const store = harness.app.get(BILLING_STORE);
    const row = await store.findSubscription(harness.organizationId);
    expect(row?.plan).toBe("starter");
    expect(row?.status).toBe("active");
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

describe("checkout customer", () => {
  it("stores one Stripe customer per organization across checkouts", async () => {
    const owner = await ownerSession();
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/checkout`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ plan: "starter", interval: "month" })
      .expect(200);

    const store = harness.app.get(BILLING_STORE);
    const first = await store.findSubscription(harness.organizationId);
    expect(first?.externalCustomerId).toMatch(/^cus_mem_/);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/checkout`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ plan: "growth", interval: "month" })
      .expect(200);

    const second = await store.findSubscription(harness.organizationId);
    expect(second?.externalCustomerId).toBe(first?.externalCustomerId);
  });
});

describe("checkout interval", () => {
  it("rejects annual billing until yearly prices exist", async () => {
    const owner = await ownerSession();
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/checkout`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ plan: "starter", interval: "year" })
      .expect(400);
    expect(response.body.error.code).toBe("validation_failed");
    expect(response.body.error.message).toMatch(/annual/i);
  });
});

describe("planFromPrice", () => {
  it("updates the plan from a Customer Portal price lookup_key even when metadata is stale", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_portal_old",
        type: "customer.subscription.updated",
        created: 5_000,
        data: {
          id: "sub_portal_1",
          customer: "cus_portal",
          status: "active",
          metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
        },
      })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/billing/webhooks/stripe`)
      .set("stripe-signature", "whsec_test")
      .send({
        id: "evt_portal_new",
        type: "customer.subscription.updated",
        created: 5_100,
        data: {
          id: "sub_portal_1",
          customer: "cus_portal",
          status: "active",
          metadata: { organizationId: harness.organizationId, plan: "starter", interval: "month" },
          items: {
            data: [
              {
                price: {
                  id: "price_growth_live",
                  lookup_key: "growth_month",
                  recurring: { interval: "month" },
                },
              },
            ],
          },
        },
      })
      .expect(200);

    const store = harness.app.get(BILLING_STORE);
    const row = await store.findSubscription(harness.organizationId);
    expect(row?.plan).toBe("growth");
    expect(row?.interval).toBe("month");
  });
});
