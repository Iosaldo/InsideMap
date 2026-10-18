import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";

/**
 * The signal detail surface: the evidence trail a console renders next to a
 * detection, and the two state changes an operator can make.
 *
 * Every signal here is produced by the real pipeline rather than written
 * directly, so the correlated events these endpoints return are the ones the
 * detectors actually cited.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness({ plan: "growth" });
});

afterEach(async () => {
  await harness.close();
});

function post(path: string, body: object) {
  return request(harness.app.getHttpServer())
    .post(`${BASE}${path}`)
    .set("X-API-Key", harness.apiKey)
    .send(body);
}

/** Drives the pipeline until a signal exists, and returns it. */
async function raiseSignal(): Promise<Record<string, any>> {
  // A period of normal behaviour first: the detectors refuse to speak before
  // they have a notion of normal.
  for (let round = 0; round < 8; round += 1) {
    for (let i = 0; i < 5; i += 1) {
      await post("/events", eventBody()).expect(202);
    }
    await harness.drain();
  }

  for (let i = 0; i < 15; i += 1) {
    await post("/events", eventBody({ outcome: "failure", durationMs: 900 })).expect(202);
  }
  await harness.drain();

  const response = await request(harness.app.getHttpServer())
    .get(`${BASE}/signals`)
    .set("X-API-Key", harness.apiKey)
    .expect(200);

  const signal = (response.body.data as Array<Record<string, any>>)[0];
  expect(signal, "the pipeline produced no signal to test against").toBeDefined();
  return signal!;
}

describe("correlated events", () => {
  it("returns the events the signal was raised from, newest first", async () => {
    const signal = await raiseSignal();
    expect(signal.relatedEventIds.length).toBeGreaterThan(0);

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals/${signal.id}/events`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);

    const events = response.body.data as Array<Record<string, any>>;
    expect(events.length).toBeGreaterThan(0);

    for (const event of events) {
      expect(typeof event.id).toBe("string");
      expect(typeof event.type).toBe("string");
      expect(Number.isFinite(event.timestamp)).toBe(true);
      // The compact shape: no payload leaves the API here, because the detail
      // view has nowhere to put a dozen request bodies.
      expect(event.payload).toBeUndefined();
      expect(event.metadata).toBeUndefined();
    }

    const timestamps = events.map((event) => event.timestamp as number);
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  it("caps what it returns rather than resolving an unbounded list", async () => {
    const signal = await raiseSignal();

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals/${signal.id}/events`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);

    expect((response.body.data as unknown[]).length).toBeLessThanOrEqual(12);
  });

  it("refuses a signal belonging to another organization", async () => {
    const signal = await raiseSignal();
    const other = await harness.addTenant("org_other");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals/${signal.id}/events`)
      .set("X-API-Key", other.apiKey)
      .expect(404);

    // Absent, not forbidden: the difference would confirm the id exists.
    expect(response.body.error.code).toBe("signal_not_found");
  });
});

describe("signal state changes", () => {
  it("mutes a signal without resolving it", async () => {
    const signal = await raiseSignal();

    const muted = await request(harness.app.getHttpServer())
      .post(`${BASE}/signals/${signal.id}/mute`)
      .set("X-API-Key", harness.apiKey)
      .expect(201);

    expect(muted.body.data.state).toBe("muted");

    // Still tracked, still findable — muting hides a condition from the default
    // view, it does not declare it over.
    const listed = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals?states=muted`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);

    expect((listed.body.data as Array<{ id: string }>).map((s) => s.id)).toContain(signal.id);
  });

  it("records the person who acknowledged, not an empty field", async () => {
    const signal = await raiseSignal();
    const person = await harness.createUser({ role: "operator" });
    const session = await harness.signIn(person.email, person.password);

    const acknowledged = await request(harness.app.getHttpServer())
      .post(`${BASE}/signals/${signal.id}/acknowledge`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(201);

    expect(acknowledged.body.data.state).toBe("acknowledged");
    // A user principal carries no API key id; reading that field alone recorded
    // `undefined` for every acknowledgement a person ever made.
    expect(acknowledged.body.data.acknowledgedBy).toBe(person.userId);
  });

  it("refuses both state changes to a read-only credential", async () => {
    const signal = await raiseSignal();
    const readOnly = await createHarness({ scopes: ["events:write", "signals:read"] });

    try {
      // A second harness has its own in-memory store, so the signal id is used
      // only to prove the request is refused before anything is looked up.
      for (const action of ["acknowledge", "mute"]) {
        const response = await request(readOnly.app.getHttpServer())
          .post(`${BASE}/signals/${signal.id}/${action}`)
          .set("X-API-Key", readOnly.apiKey)
          .expect(403);

        expect(response.body.error.code).toBe("permission_denied");
      }
    } finally {
      await readOnly.close();
    }
  });
});
