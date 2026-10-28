import { describe, expect, it, vi } from "vitest";

import { HealthController } from "./health.controller";
import type { AppConfigService } from "../../config/config.service";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { EventRepository, EventStream } from "../../ports";

/**
 * Readiness decides whether a replica is handed traffic, so the invariant is
 * one-directional: it may report not-ready when the process is fine, but it may
 * never report ready when a dependency the product cannot work without is gone.
 *
 * The database was originally left out of the probe entirely. A replica whose
 * `DATABASE_URL` pointed at a dead host answered `ready` with a 200 and was put
 * into rotation, where every read surface in the product then failed.
 */

function controllerWith(options: {
  streamDepth?: () => Promise<number>;
  streamPending?: () => Promise<number>;
  pendingBacklog?: () => Promise<{ pendingCount: number; oldestReceivedAt: number | null }>;
  prisma?: PrismaService | undefined;
  streamDriver?: "redis" | "memory";
}): HealthController {
  const config = {
    get: (key: string) => (key === "STREAM_DRIVER" ? (options.streamDriver ?? "memory") : undefined),
  } as unknown as AppConfigService;

  const stream = {
    depth: options.streamDepth ?? (async () => 0),
    pendingCount: options.streamPending ?? (async () => 0),
  } as unknown as EventStream;

  const events = {
    pendingBacklog:
      options.pendingBacklog ?? (async () => ({ pendingCount: 0, oldestReceivedAt: null })),
  } as unknown as EventRepository;

  const controller = new HealthController(config, stream, events, options.prisma);
  // The probe logs the reason it is hiding from the response; tests should not
  // print a stack for a failure they arranged on purpose.
  vi.spyOn(controller["logger"], "error").mockImplementation(() => undefined);
  return controller;
}

/** Captures what the controller writes, since it responds via `@Res()`. */
function responseSpy() {
  const json = vi.fn();
  // Typed argument, so `mock.calls[0][0]` below is a number rather than `never`.
  const response = { status: vi.fn((_code: number) => ({ json })) };
  return {
    response: response as never,
    get status() {
      return response.status.mock.calls[0]?.[0];
    },
    get body() {
      return json.mock.calls[0]?.[0] as {
        status: string;
        dependencies: { name: string; status: string; detail?: string }[];
        queue?: {
          streamDepth: number;
          streamPending: number;
          pendingEvents: number;
          oldestPendingAgeMs: number | null;
        };
      };
    },
  };
}

const workingPrisma = { $queryRaw: async () => [{ "?column?": 1 }] } as unknown as PrismaService;
const deadPrisma = {
  $queryRaw: async () => {
    throw new Error("connect ECONNREFUSED 10.0.0.4:5432 password=hunter2");
  },
} as unknown as PrismaService;

describe("readiness", () => {
  it("reports ready when the database and the stream both answer", async () => {
    const spy = responseSpy();
    await controllerWith({ prisma: workingPrisma }).ready(spy.response);

    expect(spy.status).toBe(200);
    expect(spy.body.status).toBe("ready");
    expect(spy.body.dependencies).toEqual([
      { name: "postgres", status: "up", detail: undefined },
      { name: "stream(memory)", status: "up", detail: "depth=0 pending=0" },
    ]);
    expect(spy.body.queue).toEqual({
      streamDepth: 0,
      streamPending: 0,
      pendingEvents: 0,
      oldestPendingAgeMs: null,
    });
  });

  it("reports oldest pending age and stream pending without leaking identities", async () => {
    const spy = responseSpy();
    const receivedAt = Date.now() - 60_000;
    await controllerWith({
      prisma: workingPrisma,
      streamDepth: async () => 76,
      streamPending: async () => 76,
      pendingBacklog: async () => ({ pendingCount: 76, oldestReceivedAt: receivedAt }),
    }).ready(spy.response);

    expect(spy.status).toBe(200);
    expect(spy.body.queue?.streamDepth).toBe(76);
    expect(spy.body.queue?.streamPending).toBe(76);
    expect(spy.body.queue?.pendingEvents).toBe(76);
    expect(spy.body.queue?.oldestPendingAgeMs).toBeGreaterThanOrEqual(60_000);
    expect(JSON.stringify(spy.body)).not.toContain("evt_");
    expect(JSON.stringify(spy.body)).not.toContain("org_");
  });

  it("refuses traffic when the database is unreachable", async () => {
    const spy = responseSpy();
    await controllerWith({ prisma: deadPrisma }).ready(spy.response);

    expect(spy.status).toBe(503);
    expect(spy.body.status).toBe("not-ready");
    expect(spy.body.dependencies).toContainEqual({
      name: "postgres",
      status: "down",
      detail: "unreachable",
    });
  });

  it("says nothing about why a dependency is down", async () => {
    const spy = responseSpy();
    await controllerWith({ prisma: deadPrisma }).ready(spy.response);

    // This endpoint is public — it has to be, or an orchestrator could not probe
    // it — and driver errors carry hosts, ports and sometimes credentials.
    const serialised = JSON.stringify(spy.body);
    expect(serialised).not.toContain("10.0.0.4");
    expect(serialised).not.toContain("hunter2");
  });

  it("refuses traffic when the stream is unreachable", async () => {
    const spy = responseSpy();
    await controllerWith({
      prisma: workingPrisma,
      streamDriver: "redis",
      streamDepth: async () => {
        throw new Error("redis is gone");
      },
    }).ready(spy.response);

    expect(spy.status).toBe(503);
    expect(spy.body.dependencies).toContainEqual({
      name: "redis",
      status: "down",
      detail: "unreachable",
    });
  });

  it("checks no database when the memory driver is selected", async () => {
    const spy = responseSpy();
    // `PERSISTENCE_DRIVER=memory` never constructs the client, so the optional
    // injection arrives undefined and there is nothing to reach.
    await controllerWith({ prisma: undefined }).ready(spy.response);

    expect(spy.status).toBe(200);
    expect(spy.body.dependencies.map((dependency) => dependency.name)).toEqual(["stream(memory)"]);
  });
});

describe("liveness", () => {
  it("checks nothing external", () => {
    const depth = vi.fn(async () => 0);
    const controller = controllerWith({ prisma: deadPrisma, streamDepth: depth });

    // Wiring a dependency check into liveness turns a brief database blip into a
    // rolling restart of every replica.
    expect(controller.live()).toEqual({ status: "ok" });
    expect(depth).not.toHaveBeenCalled();
  });
});
