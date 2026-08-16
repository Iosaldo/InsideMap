import { Inject, Injectable, Logger } from "@nestjs/common";

import {
  AUDIT_LOG_REPOSITORY,
  CLOCK,
  ID_GENERATOR,
  type AuditLogRepository,
  type AuditStatus,
  type Clock,
  type IdGenerator,
} from "../../ports";

export interface AuditRecordInput {
  organizationId: string;
  actorUserId: string | null;
  actorEmail: string;
  actorName: string;
  /** Dotted and past-tense-free, e.g. `signal.acknowledge`. */
  action: string;
  resourceType: string;
  resource: string;
  status: AuditStatus;
  context?: { ip: string | null; userAgent: string | null };
  metadata?: Record<string, string>;
}

/**
 * The audit log.
 *
 * Three decisions, each of which is the difference between a record somebody can
 * rely on and a record that merely exists:
 *
 * **Failures and denials are recorded, not just successes.** A log of everything
 * that worked answers "what changed"; it cannot answer "who has been trying to
 * get in", which is the question an audit log is usually opened to settle.
 *
 * **The actor's email and name are denormalised onto the row.** An entry has to
 * stay readable after the account it names is renamed or disabled, and a join
 * that can return null is not a record of who did something.
 *
 * **Writing never fails the action.** An audit write that throws would let a
 * logging fault roll back an operator's decision. It is logged loudly instead —
 * losing the record is bad, losing the work is worse, and silently swallowing
 * both is worst.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @Inject(AUDIT_LOG_REPOSITORY) private readonly repository: AuditLogRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async record(input: AuditRecordInput): Promise<void> {
    try {
      await this.repository.append({
        id: this.ids.generate("aud"),
        organizationId: input.organizationId,
        timestamp: this.clock.now(),
        actorUserId: input.actorUserId,
        actorEmail: input.actorEmail,
        actorName: input.actorName,
        action: input.action,
        resourceType: input.resourceType,
        resource: input.resource,
        status: input.status,
        ip: input.context?.ip ?? null,
        userAgent: input.context?.userAgent ?? null,
        metadata: input.metadata ?? {},
      });
    } catch (error) {
      this.logger.error({
        message: "Failed to write an audit entry",
        action: input.action,
        resource: input.resource,
        err: error,
      });
    }
  }
}
