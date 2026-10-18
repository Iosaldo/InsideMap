import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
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
            ...(exception.extra ?? {}),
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

    const pool = prismaPoolFailure(exception);
    if (pool) {
      this.logger.error({
        kind: "pool_wait",
        requestId,
        code: pool.code,
        connectionLimit: pool.connectionLimit,
        timeout: pool.timeout,
      });
      const unavailable = AppError.databaseUnavailable();
      return {
        status: unavailable.status,
        body: {
          error: {
            code: unavailable.code,
            message: unavailable.message,
            detail: unavailable.detail,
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
            code: status === 404 ? "not_found" : serverFault ? "internal_error" : "validation_failed",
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

function prismaPoolFailure(exception: unknown): {
  code: string;
  connectionLimit?: number;
  timeout?: number;
} | null {
  if (exception instanceof Prisma.PrismaClientKnownRequestError && exception.code === "P2024") {
    const meta = exception.meta as { connection_limit?: number; timeout?: number } | undefined;
    return {
      code: exception.code,
      connectionLimit: meta?.connection_limit,
      timeout: meta?.timeout,
    };
  }
  if (exception instanceof Prisma.PrismaClientInitializationError) {
    return { code: exception.errorCode ?? "P1001" };
  }
  return null;
}
