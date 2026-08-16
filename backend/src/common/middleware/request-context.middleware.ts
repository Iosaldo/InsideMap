import { randomUUID } from "node:crypto";

import { Injectable, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

/**
 * Assigns every request a stable id.
 *
 * An inbound `x-request-id` is honoured so a trace started at the edge (or by
 * the frontend) stays joined up across services; otherwise one is generated.
 * The id is echoed back on the response and appears in every log line and error
 * body, which is what makes a user-reported failure findable in the logs.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const inbound = request.headers["x-request-id"];
    const requestId =
      typeof inbound === "string" && inbound.trim().length > 0 && inbound.length <= 128
        ? inbound.trim()
        : randomUUID();

    request.headers["x-request-id"] = requestId;
    response.setHeader("x-request-id", requestId);

    next();
  }
}
