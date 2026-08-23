import { Controller, Get, Inject, Res, Logger } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { Public } from "../auth/decorators";
import { AppConfigService } from "../../config/config.service";
import { EVENT_STREAM, type EventStream } from "../../ports";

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
  ) {}

  @Get()
  @ApiOperation({ summary: "Overall service health" })
  async health(@Res() response: Response): Promise<void> {
    const dependencies = await this.probe();
    const healthy = dependencies.every((dependency) => dependency.status === "up");

    response.status(healthy ? 200 : 503).json({
      status: healthy ? "ok" : "degraded",
      uptimeSeconds: Math.round(process.uptime()),
      dependencies,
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
    const dependencies = await this.probe();
    const ready = dependencies.every((dependency) => dependency.status === "up");

    response.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not-ready", dependencies });
  }

  private async probe(): Promise<DependencyStatus[]> {
    const checks: DependencyStatus[] = [];

    // A stream that cannot report its depth cannot be consumed from either, so
    // this doubles as a connectivity check.
    try {
      const depth = await this.stream.depth();
      checks.push({
        name: this.config.get("STREAM_DRIVER") === "redis" ? "redis" : "stream(memory)",
        status: "up",
        detail: `depth=${depth}`,
      });
    } catch (error) {
      // The reason is logged, not returned. This endpoint is `@Public()` — it
      // has to be, or an orchestrator could not probe it — and a driver's error
      // message routinely carries the host, the port and sometimes the
      // connection string itself. "unreachable" is all an orchestrator needs;
      // whoever is debugging has the logs.
      this.logger.error({ error }, "Readiness probe: stream dependency is down");

      checks.push({
        name: this.config.get("STREAM_DRIVER") === "redis" ? "redis" : "stream(memory)",
        status: "down",
        detail: "unreachable",
      });
    }

    return checks;
  }
}
