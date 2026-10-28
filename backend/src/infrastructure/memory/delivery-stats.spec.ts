import { describe, expect, it } from "vitest";

import { MemoryEventRepository } from "./memory.adapters";
import { makeEvent } from "../../../test/support/factories";

/**
 * Integration error rate counts pipeline failures, not business outcomes.
 *
 * A Stripe `invoice.payment_failed` is a successful delivery of a failed
 * payment. Counting it in `failures` made a healthy connector look Critical.
 */
describe("MemoryEventRepository.deliveryStatsBySource", () => {
  const now = 1_772_000_000_000;

  it("counts only processingStatus=failed as failures", async () => {
    const events = new MemoryEventRepository();

    await events.insertIfAbsent(
      makeEvent({
        id: "evt_biz",
        source: "stripe",
        sourceEventId: "src_biz",
        idempotencyKey: "key_biz",
        timestamp: now,
        receivedAt: now,
        outcome: "failure",
        processingStatus: "processed",
      }),
    );
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_timeout",
        source: "stripe",
        sourceEventId: "src_timeout",
        idempotencyKey: "key_timeout",
        timestamp: now + 1,
        receivedAt: now + 1,
        outcome: "timeout",
        processingStatus: "pending",
      }),
    );
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_proc",
        source: "stripe",
        sourceEventId: "src_proc",
        idempotencyKey: "key_proc",
        timestamp: now + 2,
        receivedAt: now + 2,
        outcome: "success",
        processingStatus: "failed",
      }),
    );
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_other_org",
        organizationId: "org_other",
        source: "stripe",
        sourceEventId: "src_other",
        idempotencyKey: "key_other",
        timestamp: now,
        receivedAt: now,
        processingStatus: "failed",
      }),
    );

    const [stripe] = await events.deliveryStatsBySource("org_test", now - 1_000, now + 10_000);

    expect(stripe).toMatchObject({
      source: "stripe",
      total: 3,
      failures: 1,
      businessFailures: 2,
    });
  });
});
