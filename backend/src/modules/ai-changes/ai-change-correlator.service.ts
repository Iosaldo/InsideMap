import { Inject, Injectable, Logger } from "@nestjs/common";

import { applyGithubEvent } from "../../domain/ai-changes/correlator";
import {
  toUnreviewedMergeSignal,
  unreviewedMergeFingerprint,
} from "../../domain/ai-changes/unreviewed-merge";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { Signal } from "../../domain/signals/signal";
import { asRecord, readPath, readString } from "../../domain/events/payload";
import {
  AI_CHANGE_REPOSITORY,
  CLOCK,
  ID_GENERATOR,
  INTEGRATION_REPOSITORY,
  SIGNAL_REPOSITORY,
  type AiChangeRepository,
  type Clock,
  type IdGenerator,
  type IntegrationRepository,
  type SignalRepository,
} from "../../ports";
import { SignalDispatcherService } from "../processing/signal-dispatcher.service";

/**
 * Folds GitHub PR / review / merge / deploy events into `ai_change_records`
 * and raises the unreviewed-merge signal. Called from `ProcessingService`
 * inside `runWithOrganizationRls`. Failures here must not fail detection.
 */
@Injectable()
export class AiChangeCorrelatorService {
  private readonly logger = new Logger(AiChangeCorrelatorService.name);

  constructor(
    @Inject(AI_CHANGE_REPOSITORY) private readonly changes: AiChangeRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly dispatcher: SignalDispatcherService,
  ) {}

  async observe(event: CanonicalEvent): Promise<void> {
    if (event.source !== "github") return;

    try {
      await this.observeUnsafe(event);
    } catch (error) {
      this.logger.warn(
        { error, eventId: event.id, organizationId: event.organizationId },
        "AI change correlation failed; detection continues",
      );
    }
  }

  private async observeUnsafe(event: CanonicalEvent): Promise<void> {
    const repository = repositoryOf(event);
    const prNumber = prNumberOf(event);
    const sha = shaOf(event);
    const subscribed = await this.reviewSubscribed(event.organizationId, repository);

    const current =
      repository && prNumber !== null
        ? await this.changes.findByPr(event.organizationId, "github", repository, prNumber)
        : null;
    const bySha = sha ? await this.changes.findBySha(event.organizationId, sha) : null;

    const result = applyGithubEvent({
      event,
      current,
      bySha: bySha && bySha.id !== current?.id ? bySha : null,
      generateId: (prefix) => this.ids.generate(prefix),
      now: this.clock.now(),
      reviewEventsSubscribed: subscribed,
    });

    if (!result.record) return;

    const saved = await this.changes.upsert(result.record);
    if (result.absorbId && result.absorbId !== saved.id) {
      await this.changes.delete(event.organizationId, result.absorbId);
    }

    if (!result.raisedUnreviewedMerge) return;

    const fingerprint = unreviewedMergeFingerprint(saved);
    const existing = await this.signals.findOpenByFingerprint(event.organizationId, fingerprint);
    const signal = toUnreviewedMergeSignal(saved, this.ids, this.clock.now(), existing);
    const persisted: Signal = await this.signals.upsertByFingerprint(signal);
    await this.changes.upsert({
      ...saved,
      linkedSignalIds: saved.linkedSignalIds.includes(persisted.id)
        ? saved.linkedSignalIds
        : [...saved.linkedSignalIds, persisted.id],
    });
    if (!existing) await this.dispatcher.announce([persisted]);
  }

  private async reviewSubscribed(organizationId: string, repository: string | null): Promise<boolean> {
    if (!repository) return false;
    const integrations = await this.integrations.list(organizationId);
    return integrations.some((integration) => {
      if (integration.vendor !== "github") return false;
      if (integration.externalId !== repository) return false;
      const events = integration.settings["subscribedEvents"];
      return Array.isArray(events) && events.includes("pull_request_review");
    });
  }
}

function repositoryOf(event: CanonicalEvent): string | null {
  const fromMeta = event.metadata.repository;
  if (typeof fromMeta === "string" && fromMeta.includes("/")) return fromMeta;
  return readString(event.payload, "repository", "full_name");
}

function prNumberOf(event: CanonicalEvent): number | null {
  const pr = asRecord(event.metadata.pr) ?? asRecord(readPath(event.payload, "pull_request"));
  const n = pr && typeof pr.number === "number" ? pr.number : Number(readString(pr, "number"));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function shaOf(event: CanonicalEvent): string | null {
  const pr = asRecord(event.metadata.pr);
  return (
    (typeof pr?.mergeCommitSha === "string" ? pr.mergeCommitSha : null) ??
    readString(event.payload, "pull_request", "merge_commit_sha") ??
    readString(event.payload, "deployment", "sha") ??
    event.correlationId
  );
}
