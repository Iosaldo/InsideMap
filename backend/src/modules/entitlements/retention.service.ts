import { Inject, Injectable, Logger } from "@nestjs/common";

import {
  ACCOUNT_REPOSITORY,
  CLOCK,
  EVENT_REPOSITORY,
  SETTINGS_REPOSITORY,
  SIGNAL_REPOSITORY,
  type AccountRepository,
  type Clock,
  type EventRepository,
  type SettingsRepository,
  type SignalRepository,
} from "../../ports";
import { EntitlementsService } from "./entitlements.service";
import { runWithRls } from "../../infrastructure/prisma/rls-context";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionSweepResult {
  organizations: number;
  eventsDeleted: number;
  signalsDeleted: number;
}

/**
 * Deletes events and signals older than the effective retention window.
 *
 * Effective retention is `min(org setting, plan cap)`. Audit rows are never
 * touched: org admins cannot shorten that trail, and this job does not delete
 * it at any age.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly entitlements: EntitlementsService,
  ) {}

  async sweep(): Promise<RetentionSweepResult> {
    const ids = await this.accounts.listOrganizationIds();
    const result: RetentionSweepResult = {
      organizations: ids.length,
      eventsDeleted: 0,
      signalsDeleted: 0,
    };

    for (const organizationId of ids) {
      const purged = await this.purgeOrganization(organizationId);
      result.eventsDeleted += purged.eventsDeleted;
      result.signalsDeleted += purged.signalsDeleted;
    }

    if (result.eventsDeleted > 0 || result.signalsDeleted > 0) {
      this.logger.log(
        {
          organizations: result.organizations,
          eventsDeleted: result.eventsDeleted,
          signalsDeleted: result.signalsDeleted,
        },
        "Retention sweep completed",
      );
    }

    return result;
  }

  async purgeOrganization(
    organizationId: string,
  ): Promise<{ eventsDeleted: number; signalsDeleted: number }> {
    return runWithRls({ organizationId }, () => this.purgeInScope(organizationId));
  }

  private async purgeInScope(
    organizationId: string,
  ): Promise<{ eventsDeleted: number; signalsDeleted: number }> {
    const settings = await this.settings.find(organizationId);
    const effective = await this.entitlements.effectiveRetention(organizationId, settings);
    const now = this.clock.now();

    const eventsDeleted = await this.events.deleteOlderThan(
      organizationId,
      now - effective.eventRetentionDays * DAY_MS,
    );
    const signalsDeleted = await this.signals.deleteOlderThan(
      organizationId,
      now - effective.signalRetentionDays * DAY_MS,
    );

    return { eventsDeleted, signalsDeleted };
  }
}
