import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Recommendations, end to end.
 *
 * Approving a recommendation is the most consequential action in the product:
 * it turns the platform's analysis into something a person is accountable for.
 * The tests below are weighted accordingly — most of them are about the write
 * path, and the ones that matter most are the concurrency and authorisation
 * cases, because those are the failures that produce a decision trail nobody
 * can trust.
 *
 * A fresh harness per test, rather than one for the file: these tests mutate
 * the state they assert on, and a shared fixture would make them order-dependent.
 */

const BASE = "/api/v1";

let harness: Harness;

async function tokenFor(role: string, organizationId?: string): Promise<string> {
  const person = await harness.createUser({ role, organizationId });
  const session = await harness.signIn(person.email, person.password);
  return session.accessToken;
}

function decide(token: string, id: string, body: Record<string, unknown>) {
  return request(harness.app.getHttpServer())
    .post(`${BASE}/recommendations/${id}/decision`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read", "recommendations:read", "recommendations:write"],
  });
  harness.seedRecommendation({ id: "rec_1" });
});

afterEach(async () => {
  await harness.close();
});

describe("reading recommendations", () => {
  it("lists them, with an uncertainty band on every projection", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data).toHaveLength(1);

    for (const metric of response.body.data[0].projectedMetrics) {
      // A projection without a band is presented as a measurement, which is
      // exactly the confusion this product exists to avoid.
      expect(metric.uncertainty).toBeGreaterThan(0);
      expect(metric.projected).toBeDefined();
    }
  });

  it("returns the improvement as a range, not a point estimate", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_1`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.improvementRange).toHaveLength(2);
    expect(response.body.data.improvementRange[0]).toBeLessThan(
      response.body.data.improvementRange[1],
    );
  });

  it("filters by status", async () => {
    harness.seedRecommendation({ id: "rec_2", status: "approved" });
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations?statuses=approved`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.map((r: { id: string }) => r.id)).toEqual(["rec_2"]);
  });

  it("omits evidence signals that no longer exist rather than inventing them", async () => {
    harness.seedRecommendation({ id: "rec_ghost", evidenceSignalIds: ["sig_deleted"] });
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_ghost/evidence`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data).toEqual([]);
  });

  it("404s for a recommendation that does not exist", async () => {
    const token = await tokenFor("owner");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_nope`)
      .set("Authorization", `Bearer ${token}`)
      .expect(404);
  });
});

describe("deciding", () => {
  it("approves, moves the status, and appends to the trail", async () => {
    const token = await tokenFor("admin");
    const response = await decide(token, "rec_1", { action: "approved", note: "Agreed." }).expect(200);

    expect(response.body.data.status).toBe("approved");
    expect(response.body.data.decisions).toHaveLength(1);
    expect(response.body.data.decisions[0].action).toBe("approved");
    expect(response.body.data.decisions[0].note).toBe("Agreed.");
  });

  it("rejects, and the trail keeps both entries when a comment follows", async () => {
    const token = await tokenFor("admin");
    await decide(token, "rec_1", { action: "rejected" }).expect(200);
    const after = await decide(token, "rec_1", { action: "commented", note: "For the record." }).expect(200);

    // Append-only: the rejection is not overwritten by the later comment.
    expect(after.body.data.status).toBe("rejected");
    expect(after.body.data.decisions.map((d: { action: string }) => d.action)).toEqual([
      "rejected",
      "commented",
    ]);
  });

  it("refuses to approve something already decided", async () => {
    const token = await tokenFor("admin");
    await decide(token, "rec_1", { action: "approved" }).expect(200);

    const second = await decide(token, "rec_1", { action: "approved" }).expect(409);
    expect(second.body.error.code).toBe("invalid_state");
  });

  it("refuses to decide on an implemented recommendation", async () => {
    harness.seedRecommendation({ id: "rec_done", status: "implemented" });
    const token = await tokenFor("admin");

    // The decision that authorised a rolled-out change is history, not a draft.
    await decide(token, "rec_done", { action: "rejected" }).expect(409);
  });

  it("allows a comment on an implemented recommendation", async () => {
    harness.seedRecommendation({ id: "rec_done2", status: "implemented" });
    const token = await tokenFor("admin");

    const response = await decide(token, "rec_done2", { action: "commented", note: "Shipped." }).expect(200);
    expect(response.body.data.status).toBe("implemented");
  });

  it("takes the actor from the session and ignores one supplied in the body", async () => {
    const person = await harness.createUser({ role: "admin", email: "real.approver@example.test" });
    const session = await harness.signIn(person.email, person.password);

    const response = await decide(session.accessToken, "rec_1", {
      action: "approved",
      actor: "Someone Else Entirely",
    }).expect(200);

    // Accepting `actor` from the body would let any caller file a decision
    // under another person's name — an audit trail that can be forged is worse
    // than none, because it is believed.
    expect(response.body.data.decisions[0].by).not.toBe("Someone Else Entirely");
  });

  it("rejects an action it does not recognise", async () => {
    const token = await tokenFor("admin");
    await decide(token, "rec_1", { action: "obliterated" }).expect(400);
  });
});

/**
 * The concurrency requirement, stated directly.
 *
 * Two operators clicking Approve at the same moment must produce one approval
 * and one decision entry. The second request is refused; it does not silently
 * succeed, and it does not append a duplicate.
 */
describe("concurrent decisions", () => {
  it("produces exactly one decision when two approvals race", async () => {
    const first = await tokenFor("admin");
    const second = await tokenFor("owner");

    const [a, b] = await Promise.all([
      decide(first, "rec_1", { action: "approved" }),
      decide(second, "rec_1", { action: "approved" }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    const winner = a.status === 200 ? a : b;
    expect(winner.body.data.status).toBe("approved");
    expect(winner.body.data.decisions).toHaveLength(1);

    // And the stored state agrees with the winner, with no second entry.
    const after = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_1`)
      .set("Authorization", `Bearer ${first}`)
      .expect(200);

    expect(after.body.data.status).toBe("approved");
    expect(after.body.data.decisions).toHaveLength(1);
  });

  it("does not let an approval and a rejection both land", async () => {
    const first = await tokenFor("admin");
    const second = await tokenFor("owner");

    const [a, b] = await Promise.all([
      decide(first, "rec_1", { action: "approved" }),
      decide(second, "rec_1", { action: "rejected" }),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);

    const after = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_1`)
      .set("Authorization", `Bearer ${first}`)
      .expect(200);

    // One outcome, one entry — never a recommendation that is both approved and
    // rejected depending on which row you read.
    expect(["approved", "rejected"]).toContain(after.body.data.status);
    expect(after.body.data.decisions).toHaveLength(1);
  });
});

describe("authorization", () => {
  it("refuses an anonymous caller", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/recommendations/rec_1/decision`)
      .send({ action: "approved" })
      .expect(401);
  });

  it.each(["viewer", "analyst", "operator"])("refuses a %s, who may read but not decide", async (role) => {
    const token = await tokenFor(role);

    await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    await decide(token, "rec_1", { action: "approved" }).expect(403);
  });

  it.each(["admin", "owner"])("admits a %s", async (role) => {
    harness.seedRecommendation({ id: `rec_${role}` });
    await decide(await tokenFor(role), `rec_${role}`, { action: "approved" }).expect(200);
  });

  it("refuses a machine credential even with the right scopes", async () => {
    // A key in a CI job is not a person, and accountability for a commitment
    // has to land on one.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/recommendations/rec_1/decision`)
      .set("X-API-Key", harness.apiKey)
      .send({ action: "approved" })
      .expect(403);
  });

  it("leaves the recommendation untouched when a decision is refused", async () => {
    const viewer = await tokenFor("viewer");
    await decide(viewer, "rec_1", { action: "approved" }).expect(403);

    const owner = await tokenFor("owner");
    const after = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_1`)
      .set("Authorization", `Bearer ${owner}`)
      .expect(200);

    // A refused approval must not leave a half-applied state behind: no status
    // change, and nothing in the trail.
    expect(after.body.data.status).toBe("proposed");
    expect(after.body.data.decisions).toEqual([]);
  });
});

describe("organization isolation", () => {
  const OTHER_ORG = "org_other_tenant";

  it("hides another organization's recommendations and refuses to decide on them", async () => {
    harness.seedRecommendation({
      id: "rec_foreign",
      title: "Confidential Proposal",
      organizationId: OTHER_ORG,
    });

    const outsider = await tokenFor("owner");

    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    expect(JSON.stringify(list.body)).not.toContain("Confidential Proposal");

    for (const path of [
      `${BASE}/recommendations/rec_foreign`,
      `${BASE}/recommendations/rec_foreign/evidence`,
    ]) {
      await request(harness.app.getHttpServer())
        .get(path)
        .set("Authorization", `Bearer ${outsider}`)
        .expect(404);
    }

    // The write path is the one that would do real damage.
    await decide(outsider, "rec_foreign", { action: "approved" }).expect(404);
  });

  it("does not let a foreign decision attempt change anything", async () => {
    harness.seedRecommendation({ id: "rec_foreign2", organizationId: OTHER_ORG });

    const outsider = await tokenFor("owner");
    await decide(outsider, "rec_foreign2", { action: "approved" }).expect(404);

    const insider = await tokenFor("owner", OTHER_ORG);
    const after = await request(harness.app.getHttpServer())
      .get(`${BASE}/recommendations/rec_foreign2`)
      .set("Authorization", `Bearer ${insider}`)
      .expect(200);

    expect(after.body.data.status).toBe("proposed");
    expect(after.body.data.decisions).toEqual([]);
  });
});
