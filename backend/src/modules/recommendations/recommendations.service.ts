import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import {
  AUDIT_LOG,
  CLOCK,
  ID_GENERATOR,
  RECOMMENDATION_REPOSITORY,
  SIGNAL_REPOSITORY,
  USER_REPOSITORY,
  type AuditLog,
  type Clock,
  type DecisionAction,
  type IdGenerator,
  type RecommendationFilters,
  type RecommendationRecord,
  type RecommendationRepository,
  type RecommendationStatus,
  type SignalRepository,
  type UserRepository,
} from "../../ports";
import type { RequestOrigin } from "../auth/auth.service";
import type { Signal } from "../../domain/signals/signal";

/**
 * Recommendations, and the decisions taken on them.
 *
 * Reading one is unremarkable. Deciding on one is the most consequential thing
 * a person can do in this product — it is the point at which the platform's
 * analysis turns into a commitment someone is accountable for — so the write
 * path is deliberately strict:
 *
 *   1. the caller's permission is checked by the guard before this runs;
 *   2. the transition is validated against the state machine below;
 *   3. the status change and the decision row are written in one transaction,
 *      conditional on the row still being in an allowed state;
 *   4. a losing caller is told 409 and nothing is written.
 *
 * Step 3 is what makes two operators clicking Approve at the same moment safe.
 */

/**
 * Which states each action may be taken from, and where it leads.
 *
 * Written as data rather than as branches so the whole policy is legible in one
 * place — and so adding a state cannot silently leave an action unguarded.
 *
 * `implemented` appears in no `from` list: once a change has been rolled out,
 * the decision that authorised it is history and must not be edited into
 * something else.
 */
const TRANSITIONS: Readonly<
  Record<DecisionAction, { from: readonly RecommendationStatus[]; to: RecommendationStatus | null }>
> = Object.freeze({
  approved: { from: ["proposed", "under-review"], to: "approved" },
  rejected: { from: ["proposed", "under-review"], to: "rejected" },
  "review-requested": { from: ["proposed"], to: "under-review" },
  // A comment records an opinion without moving anything, so it is allowed at
  // any point in the life of a recommendation, including after implementation.
  commented: { from: ["proposed", "under-review", "approved", "rejected", "implemented"], to: null },
});

/** Actions that change what the organization has committed to. */
const CONSEQUENTIAL: ReadonlySet<DecisionAction> = new Set(["approved", "rejected"]);

export interface DecisionRequest {
  organizationId: string;
  recommendationId: string;
  action: DecisionAction;
  note: string | null;
  actorUserId: string;
  origin: RequestOrigin;
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);

  constructor(
    @Inject(RECOMMENDATION_REPOSITORY) private readonly recommendations: RecommendationRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async list(
    organizationId: string,
    filters: RecommendationFilters,
    limit: number,
  ): Promise<RecommendationRecord[]> {
    return this.recommendations.list(organizationId, filters, limit);
  }

  async find(organizationId: string, id: string): Promise<RecommendationRecord> {
    const recommendation = await this.recommendations.find(organizationId, id);
    // Absent and belonging-to-someone-else are the same answer. Distinguishing
    // them would confirm that another tenant's id is real.
    if (!recommendation) throw AppError.notFound("recommendation");
    return recommendation;
  }

  /**
   * The signals cited as evidence.
   *
   * Resolved through the signal repository with the caller's organization, so a
   * recommendation that somehow references a foreign signal id yields nothing
   * rather than reaching across the tenant boundary. Missing signals are
   * dropped rather than faked: evidence that no longer exists is not evidence.
   */
  async evidence(organizationId: string, id: string): Promise<Signal[]> {
    const recommendation = await this.find(organizationId, id);

    const signals = await Promise.all(
      recommendation.evidenceSignalIds.map((signalId) =>
        this.signals.findById(organizationId, signalId),
      ),
    );

    return signals.filter((signal): signal is Signal => signal !== null);
  }

  async decide(request: DecisionRequest): Promise<RecommendationRecord> {
    const transition = TRANSITIONS[request.action];

    // Establishes existence — and, just as importantly, that the caller may see
    // it at all — before anything is written.
    const current = await this.find(request.organizationId, request.recommendationId);

    // A cheap pre-check so the common case gets a clear message. It is not the
    // guarantee: the repository re-checks the same condition atomically, which
    // is what actually prevents a double decision.
    if (!transition.from.includes(current.status)) {
      throw AppError.invalidState("recommendation", current.status, actionVerb(request.action));
    }

    const actor = await this.users.findById(request.actorUserId);
    const now = this.clock.now();

    const outcome = await this.recommendations.recordDecision({
      organizationId: request.organizationId,
      recommendationId: request.recommendationId,
      action: request.action,
      actorUserId: request.actorUserId,
      // Denormalised so the trail still reads correctly after the account is
      // deleted. A decision nobody can be attributed to is not much of a trail.
      actorName: actor?.name ?? "unknown",
      note: request.note,
      allowedFrom: transition.from,
      nextStatus: transition.to,
      at: now,
    });

    if (!outcome.applied) {
      // Reached when another request won the race between the check above and
      // the write. The caller is told the state it actually landed in, which is
      // what they need in order to decide whether to retry.
      await this.recordAudit(request, current, "denied", now, {
        reason: "state_changed",
        observedStatus: outcome.currentStatus,
      });

      throw AppError.invalidState("recommendation", outcome.currentStatus, actionVerb(request.action));
    }

    await this.recordAudit(request, outcome.recommendation, "success", now, {
      from: current.status,
      to: outcome.recommendation.status,
    });

    return outcome.recommendation;
  }

  /**
   * Writes the organization-wide audit entry.
   *
   * Note what this is *not*: it is not the authoritative record of the decision.
   * That is the `RecommendationDecision` row, written inside the same
   * transaction as the status change, so a decision without its trail entry is
   * impossible. This is the cross-cutting index an auditor reads to find every
   * consequential action in one place, and it is deliberately best-effort — an
   * audit sink that can fail an approval is a liability, and the authoritative
   * record is already safe.
   */
  private async recordAudit(
    request: DecisionRequest,
    recommendation: RecommendationRecord,
    status: "success" | "denied",
    at: number,
    metadata: Record<string, string>,
  ): Promise<void> {
    if (!CONSEQUENTIAL.has(request.action) && status === "success") {
      // A comment is not a commitment. Recording every one would bury the
      // approvals an auditor is actually looking for.
      return;
    }

    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: request.organizationId,
        actorUserId: request.actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action: `recommendation.${request.action}`,
        resourceType: "recommendation",
        resourceId: recommendation.id,
        status,
        ip: request.origin.ip,
        userAgent: request.origin.userAgent,
        requestId: request.origin.requestId,
        metadata: { title: recommendation.title, ...metadata },
        occurredAt: at,
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }
}

/** Reads naturally in "This recommendation cannot be approved". */
function actionVerb(action: DecisionAction): string {
  switch (action) {
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "review-requested":
      return "sent for review";
    case "commented":
      return "commented on";
  }
}
