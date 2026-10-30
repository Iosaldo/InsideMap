import type { ActorType } from "../events/actor";
import { actorTypeOf } from "../events/actor";
import type { CanonicalEvent } from "../events/canonical-event";
import type { AiChangeRecord, FollowUpFix } from "./ai-change";

/**
 * First-cut AI impact metrics.
 *
 * Unknown is a category of its own. A missing figure is `null`, never 0.
 * Comparisons between AI and human hide themselves when either side has fewer
 * than `minSample` observations.
 */

export const DEFAULT_REWORK_WINDOW_DAYS = 14;
export const MIN_COMPARISON_SAMPLE = 10;

export type ChangeStep = "commit" | "pr" | "review" | "merge" | "deploy";

export interface ActorCounts {
  human: number;
  ai_agent: number;
  automation: number;
  unknown: number;
  /** human + ai_agent + automation. Unknown is excluded. */
  classified: number;
  total: number;
}

export interface StepBreakdown {
  step: ChangeStep;
  counts: ActorCounts;
  /** Share of classified events. Null when nothing was classified. */
  aiPct: number | null;
  humanPct: number | null;
  automationPct: number | null;
}

export interface ReworkSegment {
  actorType: ActorType;
  merged: number;
  reverted: number;
  followUpFixes: number;
  /** (reverts + follow-ups) / merged. Null when merged is 0. */
  rate: number | null;
}

export interface AiImpactSnapshot {
  window: { from: number; to: number; reworkWindowDays: number };
  coverage: {
    classified: number;
    unknown: number;
    total: number;
    classifiedPct: number | null;
  };
  steps: StepBreakdown[];
  rework: {
    ai_agent: ReworkSegment | null;
    human: ReworkSegment | null;
    unknown: ReworkSegment;
    comparisonHidden: boolean;
    minSample: number;
  };
}

const EMPTY_COUNTS: ActorCounts = {
  human: 0,
  ai_agent: 0,
  automation: 0,
  unknown: 0,
  classified: 0,
  total: 0,
};

export function emptyCounts(): ActorCounts {
  return { ...EMPTY_COUNTS };
}

export function addActor(counts: ActorCounts, actorType: ActorType | null | undefined): ActorCounts {
  const type = actorTypeOf(actorType);
  const next = { ...counts, total: counts.total + 1, [type]: counts[type] + 1 };
  next.classified = next.human + next.ai_agent + next.automation;
  return next;
}

export function percentages(counts: ActorCounts): Pick<StepBreakdown, "aiPct" | "humanPct" | "automationPct"> {
  if (counts.classified === 0) {
    return { aiPct: null, humanPct: null, automationPct: null };
  }
  return {
    aiPct: counts.ai_agent / counts.classified,
    humanPct: counts.human / counts.classified,
    automationPct: counts.automation / counts.classified,
  };
}

const STEP_MATCHERS: Record<ChangeStep, (event: CanonicalEvent) => boolean> = {
  commit: (event) => event.source === "github" && event.eventType === "push",
  pr: (event) => event.source === "github" && event.eventType.startsWith("pull_request."),
  review: (event) => event.source === "github" && event.eventType.startsWith("pull_request_review"),
  merge: (event) =>
    event.source === "github" &&
    event.eventType === "pull_request.closed" &&
    Boolean((event.metadata.pr as { merged?: boolean } | undefined)?.merged),
  deploy: (event) => event.source === "github" && event.eventType.startsWith("deployment_status"),
};

export function breakdownByStep(events: readonly CanonicalEvent[]): StepBreakdown[] {
  const steps: ChangeStep[] = ["commit", "pr", "review", "merge", "deploy"];
  return steps.map((step) => {
    let counts = emptyCounts();
    for (const event of events) {
      if (STEP_MATCHERS[step](event)) counts = addActor(counts, event.actorType);
    }
    return { step, counts, ...percentages(counts) };
  });
}

export function reworkSegment(
  actorType: ActorType,
  records: readonly AiChangeRecord[],
  from: number,
  to: number,
  reworkWindowDays: number,
): ReworkSegment {
  const windowMs = reworkWindowDays * 24 * 60 * 60 * 1000;
  let merged = 0;
  let reverted = 0;
  let followUpFixes = 0;

  for (const record of records) {
    if (record.actorType !== actorType) continue;
    if (record.mergedAt === null || record.mergedAt < from || record.mergedAt > to) continue;
    merged += 1;
    if (record.revertedAt !== null) reverted += 1;
    followUpFixes += countFollowUps(record.followUpFixes, record.mergedAt, windowMs);
  }

  return {
    actorType,
    merged,
    reverted,
    followUpFixes,
    rate: merged === 0 ? null : (reverted + followUpFixes) / merged,
  };
}

function countFollowUps(fixes: readonly FollowUpFix[], mergedAt: number, windowMs: number): number {
  let count = 0;
  for (const fix of fixes) {
    if (fix.at > mergedAt && fix.at <= mergedAt + windowMs) count += 1;
  }
  return count;
}

export function buildImpactSnapshot(input: {
  events: readonly CanonicalEvent[];
  changes: readonly AiChangeRecord[];
  from: number;
  to: number;
  reworkWindowDays?: number;
  minSample?: number;
}): AiImpactSnapshot {
  const reworkWindowDays = input.reworkWindowDays ?? DEFAULT_REWORK_WINDOW_DAYS;
  const minSample = input.minSample ?? MIN_COMPARISON_SAMPLE;
  const steps = breakdownByStep(input.events);

  let coverage = emptyCounts();
  for (const event of input.events) coverage = addActor(coverage, event.actorType);

  const ai = reworkSegment("ai_agent", input.changes, input.from, input.to, reworkWindowDays);
  const human = reworkSegment("human", input.changes, input.from, input.to, reworkWindowDays);
  const unknown = reworkSegment("unknown", input.changes, input.from, input.to, reworkWindowDays);

  const comparisonHidden = ai.merged < minSample || human.merged < minSample;

  return {
    window: { from: input.from, to: input.to, reworkWindowDays },
    coverage: {
      classified: coverage.classified,
      unknown: coverage.unknown,
      total: coverage.total,
      classifiedPct: coverage.total === 0 ? null : coverage.classified / coverage.total,
    },
    steps,
    rework: {
      ai_agent: comparisonHidden ? null : ai,
      human: comparisonHidden ? null : human,
      unknown,
      comparisonHidden,
      minSample,
    },
  };
}
