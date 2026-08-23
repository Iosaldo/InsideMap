import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Notifications, end to end.
 *
 * The interesting cases are about addressing. A notification is either for one
 * person or for the whole tenant, and getting that wrong in either direction is
 * a real fault: one member reading a colleague's alert, or a colleague silently
 * clearing an alert somebody else needed to see.
 */

const BASE = "/api/v1";

let harness: Harness;

async function sessionFor(role: string, email?: string): Promise<{ token: string; userId: string }> {
  const person = await harness.createUser({ role, email });
  const session = await harness.signIn(person.email, person.password);
  return { token: session.accessToken, userId: person.userId };
}

beforeEach(async () => {
  harness = await createHarness({ scopes: ["events:write", "signals:read"] });
});

afterEach(async () => {
  await harness.close();
});

describe("addressing", () => {
  it("shows a person their own notifications and the tenant-wide ones", async () => {
    const alice = await sessionFor("operator", "alice@example.test");
    const bob = await sessionFor("operator", "bob@example.test");

    harness.seedNotification({ id: "n_alice", userId: alice.userId, title: "For Alice" });
    harness.seedNotification({ id: "n_bob", userId: bob.userId, title: "For Bob" });
    harness.seedNotification({ id: "n_all", userId: null, title: "For everyone" });

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/notifications`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(200);

    const titles = response.body.data.map((n: { title: string }) => n.title);

    expect(titles).toContain("For Alice");
    expect(titles).toContain("For everyone");
    expect(titles).not.toContain("For Bob");
  });

  it("refuses to let one member clear another's notification", async () => {
    const alice = await sessionFor("operator", "alice2@example.test");
    const bob = await sessionFor("operator", "bob2@example.test");

    harness.seedNotification({ id: "n_private", userId: bob.userId, title: "For Bob only" });

    // 404, the same answer an id that exists nowhere gets: telling Alice the id
    // is real would confirm something about Bob's account.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications/n_private/read`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(404);

    const bobsList = await request(harness.app.getHttpServer())
      .get(`${BASE}/notifications`)
      .set("Authorization", `Bearer ${bob.token}`)
      .expect(200);

    // And it is genuinely still unread for Bob.
    expect(bobsList.body.data.find((n: { id: string }) => n.id === "n_private").readAt).toBeNull();
  });

  it("does not let read-all reach beyond what the caller can see", async () => {
    const alice = await sessionFor("operator", "alice3@example.test");
    const bob = await sessionFor("operator", "bob3@example.test");

    harness.seedNotification({ id: "n_a", userId: alice.userId });
    harness.seedNotification({ id: "n_b", userId: bob.userId });

    await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications/read-all`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(200);

    const bobsList = await request(harness.app.getHttpServer())
      .get(`${BASE}/notifications`)
      .set("Authorization", `Bearer ${bob.token}`)
      .expect(200);

    expect(bobsList.body.data.find((n: { id: string }) => n.id === "n_b").readAt).toBeNull();
  });
});

describe("marking read", () => {
  it("marks one, and returns the updated list", async () => {
    const alice = await sessionFor("operator", "alice4@example.test");
    harness.seedNotification({ id: "n_one", userId: alice.userId });

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications/n_one/read`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(200);

    expect(response.body.data.find((n: { id: string }) => n.id === "n_one").readAt).not.toBeNull();
  });

  it("treats marking an already-read notification as success", async () => {
    const alice = await sessionFor("operator", "alice5@example.test");
    harness.seedNotification({ id: "n_twice", userId: alice.userId, read: true });

    // Not an error: reporting one would leave a stale badge on screen.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications/n_twice/read`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(200);
  });

  it("routes read-all to its own handler rather than to :id/read", async () => {
    const alice = await sessionFor("operator", "alice6@example.test");
    harness.seedNotification({ id: "n_all1", userId: alice.userId });
    harness.seedNotification({ id: "n_all2", userId: null });

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications/read-all`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(200);

    for (const notification of response.body.data) expect(notification.readAt).not.toBeNull();
  });
});

describe("access", () => {
  it("refuses an anonymous caller", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/notifications`).expect(401);
  });

  it("refuses a machine credential, which is nobody to notify", async () => {
    await request(harness.app.getHttpServer())
      .get(`${BASE}/notifications`)
      .set("X-API-Key", harness.apiKey)
      .expect(403);
  });

  it("admits every role, because seeing your own is not a privilege", async () => {
    for (const role of ["viewer", "analyst", "operator", "admin", "owner"]) {
      const session = await sessionFor(role);
      await request(harness.app.getHttpServer())
        .get(`${BASE}/notifications`)
        .set("Authorization", `Bearer ${session.token}`)
        .expect(200);
    }
  });

  it("exposes no route that creates one", async () => {
    const alice = await sessionFor("owner", "alice7@example.test");

    // A client that could post a notification could fabricate an alert that
    // looks like it came from detection.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ title: "Forged alert", body: "everything is fine", href: "/" })
      .expect(404);
  });
});

describe("organization isolation", () => {
  it("does not show a tenant-wide notification from another organization", async () => {
    harness.seedNotification({
      id: "n_foreign",
      userId: null,
      title: "Other tenant broadcast",
      organizationId: "org_other_notifications",
    });

    const alice = await sessionFor("owner", "alice8@example.test");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/notifications`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain("Other tenant broadcast");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/notifications/n_foreign/read`)
      .set("Authorization", `Bearer ${alice.token}`)
      .expect(404);
  });
});
