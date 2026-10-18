import "reflect-metadata";
import "../config/load-env";

import { NestFactory } from "@nestjs/core";

import { AppModule } from "../app.module";
import { EventWorkerService } from "../modules/processing/event-worker.service";
import { IngestionService } from "../modules/ingestion/ingestion.service";
import { runWithRls } from "../infrastructure/prisma/rls-context";
import { PrismaService } from "../infrastructure/prisma/prisma.service";
import type { TenantContext } from "../modules/auth/tenant-context";

/**
 * Demo data, produced by the system rather than written into it.
 *
 * Every event here goes through `IngestionService` — validation, normalization,
 * idempotency, the queue — and every signal is raised by the detectors from
 * those stored events. Nothing is inserted into `signals` directly.
 *
 * That distinction is the whole point. Writing plausible rows into the signals
 * table would produce the same screenshot and teach us nothing: the screen would
 * be showing our imagination rather than the pipeline's output, which is exactly
 * the failure mode this product exists to avoid.
 *
 * Run with `npm run db:seed:demo` after `npm run db:seed`. It lives under `src`
 * and runs compiled, not through a TypeScript runner: it builds the real Nest
 * container, and esbuild-based runners do not emit the decorator metadata that
 * container resolves its dependencies from.
 */

/** Detection evaluates a five-minute trailing window; see ProcessingService. */
const DETECTION_WINDOW_MS = 5 * 60_000;

/** How much history to write behind the detection window, for the timeline. */
const HISTORY_HOURS = 24;
const HISTORY_EVENTS = 360;

interface ProcessProfile {
  /** Event type prefix, which is what `deriveProcessId` turns into a process. */
  key: string;
  displayName: string;
  source: string;
  eventType: string;
  /** Typical duration in milliseconds during healthy operation. */
  baselineMs: number;
  /** Failure rate during healthy operation, 0..1. */
  baselineFailureRate: number;
}

const PROCESSES: ProcessProfile[] = [
  {
    key: "checkout",
    displayName: "Checkout",
    source: "checkout-service",
    eventType: "checkout.payment.completed",
    baselineMs: 210,
    baselineFailureRate: 0.01,
  },
  {
    key: "onboarding",
    displayName: "Customer onboarding",
    source: "identity-service",
    eventType: "onboarding.identity.verified",
    baselineMs: 640,
    baselineFailureRate: 0.02,
  },
  {
    key: "billing",
    displayName: "Billing run",
    source: "billing-worker",
    eventType: "billing.invoice.issued",
    baselineMs: 1_400,
    baselineFailureRate: 0.005,
  },
];

/**
 * A deterministic generator, so two runs of the seed describe the same world.
 *
 * `Math.random` would make the dataset different on every machine, which turns
 * "the checkout signal is missing" into an unanswerable question.
 */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    // xorshift32 — small, fast, and good enough for shaping demo data.
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 1_000_000) / 1_000_000;
  };
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed a production database");
  }

  // `--fresh` re-generates rather than re-sending. Without it, a second run
  // presents the same source event ids and the idempotency index absorbs every
  // one of them — correct behaviour, and a useful thing to watch happen.
  const fresh = process.argv.includes("--fresh");
  const runId = fresh ? Date.now().toString(36) : "demo";
  const random = makeRandom(0x5eed_1234);

  const app = await NestFactory.createApplicationContext(AppModule.forRoot(), { bufferLogs: true });

  try {
    const prisma = app.get(PrismaService);
    const ingestion = app.get(IngestionService);
    const worker = app.get(EventWorkerService);

    const organization = await runWithRls({ bypass: true }, () =>
      prisma.organization.findFirst({ orderBy: { createdAt: "asc" } }),
    );
    if (!organization) {
      throw new Error("No organization found. Run `npm run db:seed` first.");
    }

    await runWithRls({ organizationId: organization.id }, () => seedOrganization(prisma, ingestion, worker, organization, fresh, runId, random));
  } finally {
    await app.close();
  }
}

async function seedOrganization(
  prisma: PrismaService,
  ingestion: IngestionService,
  worker: EventWorkerService,
  organization: { id: string; name: string },
  fresh: boolean,
  runId: string,
  random: () => number,
): Promise<void> {
    // The seeder runs inside the trusted process, like the worker does, so it
    // constructs its own tenant context instead of presenting a credential.
    const tenant: TenantContext = {
      organizationId: organization.id,
      kind: "api-key",
      apiKeyId: "seed",
      scopes: ["*"],
    };

    // Configuration the platform cannot observe. Checkout gets a cost basis;
    // the other two deliberately do not, so the console shows both kinds of
    // signal — one with a currency figure, one honestly without.
    for (const profile of PROCESSES) {
      await prisma.processConfig.upsert({
        where: {
          organizationId_scopeKey: {
            organizationId: organization.id,
            scopeKey: `process:${profile.key}`,
          },
        },
        update: { displayName: profile.displayName },
        create: {
          id: `pcfg_demo_${profile.key}`,
          organizationId: organization.id,
          scopeKey: `process:${profile.key}`,
          slug: profile.key,
          displayName: profile.displayName,
          domain: profile.key === "billing" ? "Finance" : "Revenue",
          businessImpact: profile.key === "checkout" ? 0.9 : 0.6,
          slaTargetMs: profile.key === "checkout" ? 800 : null,
          costPerFailure: profile.key === "checkout" ? "12.50" : null,
          currency: "EUR",
        },
      });
    }

    const now = Date.now();
    let ingested = 0;
    let duplicates = 0;

    const send = async (input: {
      profile: ProcessProfile;
      index: number;
      timestamp: number;
      outcome: "success" | "failure" | "timeout";
      durationMs: number;
    }): Promise<void> => {
      const result = await ingestion.ingest(tenant, "generic", {
        body: {
          source: input.profile.source,
          eventType: input.profile.eventType,
          sourceEventId: `${runId}-${input.profile.key}-${input.index}`,
          timestamp: new Date(input.timestamp).toISOString(),
          entityType: "order",
          entityId: `ord_${input.profile.key}_${input.index}`,
          correlationId: `corr_${input.profile.key}_${Math.floor(input.index / 3)}`,
          outcome: input.outcome,
          durationMs: input.durationMs,
          payload: { amount: 1000 + input.index, currency: "EUR" },
        },
        headers: {},
      });

      ingested += 1;
      if (result.duplicate) duplicates += 1;
    };

    // ── history ───────────────────────────────────────────────────────────
    // Written behind the detection window on purpose: it gives the event
    // timeline something real to show without raising signals about a Tuesday
    // that is already over.
    const historyStart = now - HISTORY_HOURS * 3_600_000;
    const historySpan = HISTORY_HOURS * 3_600_000 - DETECTION_WINDOW_MS * 2;

    for (let i = 0; i < HISTORY_EVENTS; i += 1) {
      const profile = PROCESSES[i % PROCESSES.length]!;
      const failed = random() < profile.baselineFailureRate;

      await send({
        profile,
        index: i,
        timestamp: historyStart + Math.floor((i / HISTORY_EVENTS) * historySpan),
        outcome: failed ? "failure" : "success",
        durationMs: Math.round(profile.baselineMs * (0.7 + random() * 0.6)),
      });
    }

    await drain(worker);

    // ── normal operation, inside the window ───────────────────────────────
    // The detectors refuse to speak before they have a notion of normal, and a
    // baseline is built by evaluating repeatedly rather than all at once.
    for (let round = 0; round < 8; round += 1) {
      for (const profile of PROCESSES) {
        for (let i = 0; i < 4; i += 1) {
          await send({
            profile,
            index: 1_000 + round * 10 + i,
            timestamp: now - Math.floor(random() * DETECTION_WINDOW_MS * 0.6),
            outcome: "success",
            durationMs: Math.round(profile.baselineMs * (0.8 + random() * 0.4)),
          });
        }
      }
      await drain(worker);
    }

    // ── the degradation ───────────────────────────────────────────────────
    // Checkout starts failing and slowing at once; billing merely slows. Two
    // different conditions, so the console has more than one kind of signal to
    // show and the detectors have to disagree about severity.
    const checkout = PROCESSES[0]!;
    const billing = PROCESSES[2]!;

    for (let i = 0; i < 14; i += 1) {
      await send({
        profile: checkout,
        index: 2_000 + i,
        timestamp: now - Math.floor(random() * 60_000),
        outcome: i % 7 === 0 ? "timeout" : "failure",
        durationMs: Math.round(checkout.baselineMs * (2 + random())),
      });
    }

    // Billing only slows — no failures at all. The severities the detectors
    // assign to the two conditions should differ, and a dataset where every
    // signal comes back critical says more about the generator than about the
    // detectors.
    for (let i = 0; i < 12; i += 1) {
      await send({
        profile: billing,
        index: 3_000 + i,
        timestamp: now - Math.floor(random() * 60_000),
        outcome: "success",
        durationMs: Math.round(billing.baselineMs * (1.5 + random() * 0.4)),
      });
    }

    await drain(worker);

    const [eventCount, signals] = await Promise.all([
      prisma.event.count({ where: { organizationId: organization.id } }),
      prisma.signal.findMany({
        where: { organizationId: organization.id },
        orderBy: { detectedAt: "desc" },
        select: {
          title: true,
          severity: true,
          state: true,
          processName: true,
          potentialImpactAmount: true,
          potentialImpactCurrency: true,
        },
      }),
    ]);

    console.error(
      [
        "",
        "  InsideMap demo data generated.",
        "",
        `  Organization    ${organization.name} (${organization.id})`,
        `  Events sent     ${ingested}${duplicates > 0 ? ` (${duplicates} absorbed as duplicates)` : ""}`,
        `  Events stored   ${eventCount}`,
        `  Signals raised  ${signals.length}`,
        "",
        ...signals.map(
          (signal) =>
            `  · [${signal.severity}] ${signal.processName} — ${signal.title}` +
            (Number(signal.potentialImpactAmount) > 0
              ? ` (${signal.potentialImpactCurrency} ${Number(signal.potentialImpactAmount).toFixed(2)})`
              : " (no cost basis configured)"),
        ),
        "",
        signals.length === 0
          ? "  No signal was raised. That is a real answer, not a failure: the detectors\n" +
            "  found nothing that crossed their thresholds. Re-run with --fresh to draw a\n" +
            "  new dataset."
          : "  Every signal above was raised by the detectors from stored events.",
        "",
        duplicates > 0
          ? "  Re-running is absorbed by the idempotency index. Use --fresh to generate a\n  new dataset instead.\n"
          : "",
      ].join("\n"),
    );
}

/** Processes everything queued, in batches, until the stream is empty. */
async function drain(worker: EventWorkerService): Promise<void> {
  for (;;) {
    const result = await worker.drainOnce(64, 0);
    if (result.claimed === 0) break;
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
