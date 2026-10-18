import { Injectable, Logger, type NestInterceptor, type ExecutionContext, type CallHandler } from "@nestjs/common";
import { type Observable, finalize } from "rxjs";
import type { Request, Response } from "express";

/**
 * Records wall time per HTTP request so API latency can be told apart from
 * Prisma pool waits (those log `kind: pool_wait` on P2024).
 */
@Injectable()
export class RequestTimingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(RequestTimingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const started = Date.now();
    const requestId = (request.headers["x-request-id"] as string | undefined) ?? "unknown";

    return next.handle().pipe(
      finalize(() => {
        this.logger.log({
          kind: "http",
          method: request.method,
          path: request.originalUrl ?? request.url,
          statusCode: response.statusCode,
          durationMs: Date.now() - started,
          requestId,
        });
      }),
    );
  }
}
