import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import type { Request, Response } from "express";

import { AppError } from "../errors/app-error";
import { NormalizationError } from "../../domain/events/adapters/source-adapter";
import type { ErrorEnvelope } from "../http/envelope";

/**
 * The single exit point for every failure.
 *
 * Its job is to make sure that whatever went wrong, the client receives the
 * documented error envelope and nothing else. An unexpected exception is logged
 * in full server-side and reported to the client as an opaque `internal_error`:
 * stack traces, query fragments and driver messages describe our internals, and
 * handing them to an unauthenticated caller is a genuine disclosure risk.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();
    const requestId = (request.headers["x-request-id"] as string | undefined) ?? "unknown";

    const { status, body, logAsError } = this.describe(exception, requestId);

    if (logAsError) {
      this.logger.error(
        { err: exception, requestId, path: request.url, method: request.method },
        "Unhandled exception",
      );
    } else {
      this.logger.warn(
        { requestId, path: request.url, code: body.error.code },
        body.error.message,
      );
    }

    response.status(status).json(body);
  }

  private describe(
    exception: unknown,
    requestId: string,
  ): { status: number; body: ErrorEnvelope; logAsError: boolean } {
    if (exception instanceof AppError) {
      return {
        status: exception.status,
        body: {
          error: {
            code: exception.code,
            message: exception.message,
            detail: exception.detail,
            requestId,
          },
        },
        logAsError: false,
      };
    }

    if (exception instanceof NormalizationError) {
      return {
        status: 422,
        body: {
          error: {
            code: "invalid_payload",
            message: exception.message,
            detail: exception.reason,
            requestId,
          },
        },
        logAsError: false,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const serverFault = status >= 500;

      return {
        status,
        body: {
          error: {
            // Express and Nest raise these for malformed JSON, oversized bodies
            // and unmatched routes; they are client errors, not our failures.
            code: status === 404 ? "not_found" : serverFault ? "internal_error" : "validation_failed",
            // A 4xx message tells the caller what to fix. A 5xx one describes
            // something that went wrong inside — a framework message here can
            // name a provider, a driver or an internal route — so it is logged
            // and replaced, exactly as an unrecognised exception is.
            message: serverFault ? "An unexpected error occurred" : exception.message,
            requestId,
          },
        },
        logAsError: serverFault,
      };
    }

    return {
      status: 500,
      body: {
        error: {
          code: "internal_error",
          message: "An unexpected error occurred",
          requestId,
        },
      },
      logAsError: true,
    };
  }
}
