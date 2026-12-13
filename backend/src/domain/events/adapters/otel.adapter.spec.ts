import { describe, expect, it } from "vitest";

import { deriveProcessId } from "../../processes/correlation";
import { OtelAdapter } from "./otel.adapter";

describe("OtelAdapter", () => {
  it("maps a span, keeping nanosecond precision and dropping unlisted attributes", () => {
    const event = new OtelAdapter().normalize({
      headers: {},
      body: {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout.api" } }] },
        span: {
          traceId: "t1",
          spanId: "s1",
          name: "GET /orders",
          startTimeUnixNano: "1700000000000000000",
          endTimeUnixNano: "1700000000000500000",
          status: { code: "STATUS_CODE_ERROR", message: "user a@b.test failed" },
          attributes: [
            { key: "http.route", value: { stringValue: "/orders" } },
            { key: "url.full", value: { stringValue: "https://x.test/?token=abc" } },
          ],
        },
      },
    });

    expect(event.durationMs).toBe(0.5);
    expect(event.outcome).toBe("failure");
    expect(event.sourceEventId).toBe("t1:s1");
    expect(event.payload).toEqual({ "http.route": "/orders" });
    expect(deriveProcessId(event)).toBe("checkout-api");
  });
});
