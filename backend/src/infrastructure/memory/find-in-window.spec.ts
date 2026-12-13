import { describe, expect, it } from "vitest";

import { MemoryEventRepository } from "./memory.adapters";
import { DETECTION_WINDOW_EVENT_LIMIT } from "../../ports";
import { makeEvent } from "../../../test/support/factories";

describe("MemoryEventRepository.findInWindow", () => {
  it("returns at most the detection-window cap, keeping the newest events", async () => {
    const events = new MemoryEventRepository();
    const from = 1_000;
    const to = from + DETECTION_WINDOW_EVENT_LIMIT + 50;

    for (let i = 0; i < DETECTION_WINDOW_EVENT_LIMIT + 40; i += 1) {
      await events.insertIfAbsent(
        makeEvent({
          id: `evt_${i}`,
          timestamp: from + i,
          receivedAt: from + i,
          idempotencyKey: `key_${i}`,
          sourceEventId: `src_${i}`,
        }),
      );
    }

    const window = await events.findInWindow("org_test", from, to);

    expect(window).toHaveLength(DETECTION_WINDOW_EVENT_LIMIT);
    expect(window[0]?.timestamp).toBe(from + 40);
    expect(window[window.length - 1]?.timestamp).toBe(from + DETECTION_WINDOW_EVENT_LIMIT + 39);
  });
});

describe("MemoryEventRepository.list", () => {
  it("filters by metadata.ref without requiring a dedicated column", async () => {
    const events = new MemoryEventRepository();
    await events.insertIfAbsent(
      makeEvent({ id: "a", idempotencyKey: "a", sourceEventId: "a", metadata: { ref: "main" } }),
    );
    await events.insertIfAbsent(
      makeEvent({ id: "b", idempotencyKey: "b", sourceEventId: "b", metadata: { ref: "feat" } }),
    );

    const page = await events.list({ organizationId: "org_test", refs: ["feat"], limit: 50 });

    expect(page.items.map((event) => event.id)).toEqual(["b"]);
  });
});
