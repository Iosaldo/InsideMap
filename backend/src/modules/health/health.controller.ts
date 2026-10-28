import { Controller, Get, Inject, Optional, Res, Logger } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { Public } from "../auth/decorators";
import { AppConfigService } from "../../config/config.service";
import { EVENT_REPOSITORY, EVENT_STREAM, type EventRepository, type EventStream } from "../../ports";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

/**
 * Health endpoints.
 *
 * Liveness and readiness answer different questions and must not be conflated.
 * Liveness asks "is this process wedged?" — if it fails, the orchestrator kills
 * the container. Readiness asks "can it serve traffic right now?" — if it fails,
 * the pod is pulled from the load balancer but left alive.
 *
 * Wiring a dependency check into liveness is a well-known way to turn a brief
 * database blip into a full rolling restart of every replica, so liveness here
 * deliberately checks nothing external.
 */

interface DependencyStatus {
  name: string;
  status: "up" | "down";
  detail?: string;
}

/** Queue lag. Counts and an age only — no event ids, payloads, or tenants. */
interface QueueHealth {
  streamDepth: number;
  streamPending: number;
  pendingEvents: number;
  oldestPendingAgeMs: number | null;
}

@ApiTags("health")
@Controller("health")
// Probes must answer before any credential exists — a readiness check that
// needs a database lookup to authenticate cannot report that the database is
// down. Nothing tenant-specific is exposed: dependency names and up/down only.
@Public()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly config: AppConfigService,
    @Inject(EVENT_STREAM) private readonly stream: EventStream,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    /**
     * Named concretely, unlike everything else that reaches infrastructure.
     *
     * A port exists to hide which driver you were given, and this endpoint's
     * whole job is to report on the driver you were actually given — so the
     * abstraction is the wrong tool here, the same way `STREAM_DRIVER` is read
     * below to decide whether to call the queue "redis" or "stream(memory)".
     *
     * Optional because `PERSISTENCE_DRIVER=memory` never constructs the client.
     */
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Overall service health" })
  async health(@Res() response: Response): Promise<void> {
    const { dependencies, queue } = await this.probe();
    const healthy = dependencies.every((dependency) => dependency.status === "up");

    response.status(healthy ? 200 : 503).json({
      status: healthy ? "ok" : "degraded",
      uptimeSeconds: Math.round(process.uptime()),
      dependencies,
      queue,
    });
  }

  @Get("live")
  @ApiOperation({ summary: "Liveness — is the process running?" })
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  @Get("ready")
  @ApiOperation({ summary: "Readiness — can the process serve traffic?" })
  async ready(@Res() response: Response): Promise<void> {
    const { dependencies, queue } = await this.probe();
    const ready = dependencies.every((dependency) => dependency.status === "up");

    response.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not-ready",
      dependencies,
      queue,
    });
  }

  private async probe(): Promise<{ dependencies: DependencyStatus[]; queue: QueueHealth | undefined }> {
    const checks: DependencyStatus[] = [];

    /**
     * The database, when there is one.
     *
     * Left out originally, which meant a replica whose `DATABASE_URL` pointed at
     * a dead host reported `ready` with a 200 and was handed traffic it could
     * not serve a single row of. Every read surface in the product goes through
     * here, so it is checked first.
     */
    if (this.prisma) {
      checks.push(
        await this.check("postgres", async () => {
          await this.prisma!.$queryRaw`SELECT 1`;
          return undefined;
        }),
      );
    }

    // A stream that cannot report its depth cannot be consumed from either, so
    // this doubles as a connectivity check.
    const streamName = this.config.get("STREAM_DRIVER") === "redis" ? "redis" : "stream(memory)";
    let streamDepth = 0;
    let streamPending = 0;
    checks.push(
      await this.check(streamName, async () => {
        streamDepth = await this.stream.depth();
        streamPending = await this.stream.pendingCount();
        return `depth=${streamDepth} pending=${streamPending}`;
      }),
    );

    const queue = await this.queueHealth(streamDepth, streamPending, checks[checks.length - 1]?.status === "up");
    return { dependencies: checks, queue };
  }

  /**
   * Oldest pending age is diagnostic, not a readiness dependency. A failure
   * here must not pull the replica out of rotation.
   */
  private async queueHealth(
    streamDepth: number,
    streamPending: number,
    streamUp: boolean,
  ): Promise<QueueHealth | undefined> {
    if (!streamUp) return undefined;
    try {
      const backlog = await this.events.pendingBacklog();
      const oldestPendingAgeMs =
        backlog.oldestReceivedAt === null ? null : Math.max(0, Date.now() - backlog.oldestReceivedAt);
      return {
        streamDepth,
        streamPending,
        pendingEvents: backlog.pendingCount,
        oldestPendingAgeMs,
      };
    } catch (error) {
      this.logger.error({ error }, "Readiness probe: pending backlog unreadable");
      return { streamDepth, streamPending, pendingEvents: 0, oldestPendingAgeMs: null };
    }
  }

  /**
   * Runs one probe, reporting up or down without saying why.
   *
   * The reason is logged, not returned. This endpoint is `@Public()` — it has to
   * be, or an orchestrator could not probe it — and a driver's error message
   * routinely carries the host, the port and sometimes the connection string
   * itself. "unreachable" is all an orchestrator needs; whoever is debugging has
   * the logs.
   */
  private async check(
    name: string,
    probe: () => Promise<string | undefined>,
  ): Promise<DependencyStatus> {
    try {
      return { name, status: "up", detail: await probe() };
    } catch (error) {
      this.logger.error({ error }, `Readiness probe: ${name} is down`);
      return { name, status: "down", detail: "unreachable" };
    }
  }
}
