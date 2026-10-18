import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { ArgumentsHost } from "@nestjs/common";

import { AllExceptionsFilter } from "./all-exceptions.filter";

function hostWith(path = "/api/v1/overview/dashboard") {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({
        url: path,
        method: "GET",
        headers: { "x-request-id": "req_test" },
      }),
    }),
  } as unknown as ArgumentsHost;
  return { host, json, status };
}

describe("AllExceptionsFilter — pool exhaustion", () => {
  it("maps Prisma P2024 to a 503 database_unavailable envelope", () => {
    const filter = new AllExceptionsFilter();
    const { host, json, status } = hostWith();
    const error = new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection from the connection pool", {
      code: "P2024",
      clientVersion: "6.0.0",
      meta: { connection_limit: 1, timeout: 10 },
    });

    filter.catch(error, host);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: "database_unavailable",
        message: "This data is temporarily unavailable",
        detail: "The database could not accept the request. Retry shortly.",
        requestId: "req_test",
      },
    });
  });
});
