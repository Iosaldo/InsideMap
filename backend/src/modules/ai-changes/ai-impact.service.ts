import { Inject, Injectable } from "@nestjs/common";

import {
  buildImpactSnapshot,
  DEFAULT_REWORK_WINDOW_DAYS,
  type AiImpactSnapshot,
} from "../../domain/ai-changes/impact";
import { chainOf } from "./ai-change.view";
import type { AiChangeChain, AiChangeRecord } from "../../domain/ai-changes/ai-change";
import {
  AI_CHANGE_REPOSITORY,
  EVENT_REPOSITORY,
  type AiChangeQuery,
  type AiChangeRepository,
  type EventRepository,
} from "../../ports";
import { AppError } from "../../common/errors/app-error";

const DEFAULT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const EVENT_SAMPLE = 1_000;

@Injectable()
export class AiImpactService {
  constructor(
    @Inject(AI_CHANGE_REPOSITORY) private readonly changes: AiChangeRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
  ) {}

  async list(query: AiChangeQuery): Promise<AiChangeRecord[]> {
    return this.changes.list(query);
  }

  async chain(organizationId: string, id: string): Promise<AiChangeChain> {
    const record = await this.changes.findById(organizationId, id);
    if (!record) throw AppError.notFound("ai_change");
    return chainOf(record);
  }

  async impact(
    organizationId: string,
    options: {
      from?: number;
      to?: number;
      processId?: string;
      reworkWindowDays?: number;
    } = {},
  ): Promise<AiImpactSnapshot> {
    const to = options.to ?? Date.now();
    const from = options.from ?? to - DEFAULT_WINDOW_MS;
    const reworkWindowDays = clampDays(options.reworkWindowDays);

    const [changeRows, eventPage] = await Promise.all([
      this.changes.list({
        organizationId,
        processId: options.processId,
        from,
        to,
        limit: 500,
      }),
      this.events.list({
        organizationId,
        processId: options.processId,
        from,
        to,
        sources: ["github"],
        limit: EVENT_SAMPLE,
      }),
    ]);

    return buildImpactSnapshot({
      events: eventPage.items,
      changes: changeRows,
      from,
      to,
      reworkWindowDays,
    });
  }
}

function clampDays(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_REWORK_WINDOW_DAYS;
  return Math.min(90, Math.max(1, Math.round(value)));
}
