import { randomBytes } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { canonicalizeCidrs } from "../../infrastructure/net/cidrs";
import {
  ACCOUNT_REPOSITORY,
  API_KEY_REPOSITORY,
  AUDIT_LOG,
  CLOCK,
  ID_GENERATOR,
  SESSION_REPOSITORY,
  SETTINGS_REPOSITORY,
  USER_REPOSITORY,
  WEBHOOK_REPOSITORY,
  type WebhookFormat,
  type WebhookState,
  type AccountRepository,
  type ApiKeyRepository,
  type AuditFilters,
  type AuditLog,
  type AuditPage,
  type Clock,
  type MembershipRecord,
  type OrganizationSettingsRecord,
  type IdGenerator,
  type SessionRepository,
  type SettingsRepository,
  type UserRecord,
  type UserRepository,
  type WebhookRecord,
  type WebhookRepository,
  type WebhookView,
} from "../../ports";
import { assertPublicHttpsUrl, hostnameOf } from "../../infrastructure/net/ssrf";
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS, isRole, type Permission, type Role } from "../auth/authorization";
import type { RequestOrigin } from "../auth/auth.service";
import { MfaService } from "../auth/mfa.service";
import { PasswordResetService } from "../auth/password-reset.service";
import {
  EntitlementsService,
  type EntitlementsUsage,
  type EntitlementsView,
} from "../entitlements/entitlements.service";
import { SIGNAL_RAISED } from "../processing/signal-dispatcher.service";

/**
 * The administration surface: who is in the organization, what they may do,
 * what credentials exist, and what has happened.
 *
 * Two of these carry secrets and one carries history. The rules that follow from
 * that are enforced here rather than left to each caller:
 *
 *   - no credential material leaves this service, in any shape;
 *   - the audit trail has read methods and no others, so there is no code path
 *     that could edit it even if a permission check were relaxed.
 */

export interface OrganizationView {
  id: string;
  name: string;
  slug: string;
  plan: string;
  region: string;
  memberCount: number;
}

export interface TeamMemberView {
  id: string;
  name: string;
  email: string;
  initials: string;
  role: string;
  avatarTone: number;
  status: "active" | "invited" | "suspended";
  team: string | null;
  mfaEnabled: boolean;
  /** Null when the person has never signed in — not the epoch. */
  lastActiveAt: number | null;
  /** Null for an invitation that has not been accepted. */
  joinedAt: number | null;
}

export interface ActorContext {
  organizationId: string;
  actorUserId: string;
  origin: RequestOrigin;
}

export interface PermissionRowView {
  key: Permission;
  label: string;
  group: string;
  description: string;
  /** Which roles hold it, straight from the table the guard consults. */
  roles: Record<Role, boolean>;
}

/**
 * The settings a caller may change, because they are the ones that currently
 * do something.
 *
 * Returned with every settings response so the console renders the distinction
 * instead of offering controls that persist inert values — the same mistake the
 * onboarding form used to make with `localStorage`.
 */
export const ENFORCED_SETTINGS = Object.freeze([
  "sessionIdleMinutes",
  "requireMfa",
  "eventRetentionDays",
  "signalRetentionDays",
  "allowedCidrs",
] as const);

export interface SettingsView extends OrganizationSettingsRecord {
  enforced: readonly string[];
  entitlements: EntitlementsView;
  usage: EntitlementsUsage;
}

export interface ApiKeyView {
  id: string;
  name: string;
  /** The non-secret lookup handle. The key itself is shown once, at creation. */
  prefix: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
}

/**
 * How each permission is described on the team page.
 *
 * The keys come from `PERMISSIONS`, so a permission added to the authorization
 * table without a description here fails the exhaustiveness check below rather
 * than quietly disappearing from the matrix an administrator reads.
 */
const PERMISSION_COPY: Readonly<Record<Permission, { label: string; group: string; description: string }>> =
  Object.freeze({
    "processes.view": {
      label: "View processes",
      group: "Processes",
      description: "See the process map, health and history.",
    },
    "processes.edit": {
      label: "Edit processes",
      group: "Processes",
      description: "Change process configuration, SLA targets and cost basis.",
    },
    "signals.view": {
      label: "View signals",
      group: "Signals",
      description: "See detected deviations and the evidence behind them.",
    },
    "signals.acknowledge": {
      label: "Acknowledge signals",
      group: "Signals",
      description: "Take ownership of a signal and mute recurring noise.",
    },
    "recommendations.view": {
      label: "View recommendations",
      group: "Recommendations",
      description: "Read proposals, their projections and their risks.",
    },
    "recommendations.approve": {
      label: "Decide on recommendations",
      group: "Recommendations",
      description: "Approve or reject a proposal on the organisation's behalf.",
    },
    "simulations.run": {
      label: "Run simulations",
      group: "Simulations",
      description: "Project scenarios against observed baselines.",
    },
    "integrations.manage": {
      label: "Manage integrations",
      group: "Configuration",
      description: "Connect, disconnect and remove sources of events.",
    },
    "members.manage": {
      label: "Manage members",
      group: "Configuration",
      description: "Invite people, change roles, revoke access and reset MFA.",
    },
    "billing.manage": {
      label: "Manage billing",
      group: "Configuration",
      description: "See plan usage and request an upgrade.",
    },
    "security.manage": {
      label: "Manage security",
      group: "Governance",
      description: "Session timeout, MFA policy, data retention and IP allowlists.",
    },
    "audit.view": {
      label: "View audit log",
      group: "Governance",
      description: "Read the record of who did what, including refused attempts.",
    },
    "api-keys.manage": {
      label: "Manage API keys",
      group: "Configuration",
      description: "Mint and revoke machine credentials.",
    },
  });

@Injectable()
export class OrganizationService {
  private readonly logger = new Logger(OrganizationService.name);

  constructor(
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(API_KEY_REPOSITORY) private readonly apiKeys: ApiKeyRepository,
    @Inject(WEBHOOK_REPOSITORY) private readonly webhooks: WebhookRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepository,
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    private readonly mfa: MfaService,
    private readonly entitlements: EntitlementsService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly passwordResets: PasswordResetService,
  ) {}

  /**
   * Adds somebody to the organization.
   *
   * The invitation creates no credential. A brand-new account is written with
   * no password and in the `invited` state, so it cannot be signed into until
   * the person sets one through the reset flow — an invitation must never
   * hand somebody an account whose password a colleague chose.
   */
  async invite(
    context: ActorContext,
    input: { email: string; name: string; role: string; team: string | null },
  ): Promise<TeamMemberView> {
    this.requireAssignableRole(input.role);

    const existing = await this.users.findByEmail(input.email);
    if (existing) {
      const membership = await this.users.findMembership(existing.id, context.organizationId);
      if (membership) {
        throw AppError.invalidState("membership", "already a member", "invited again");
      }
    }

    await this.entitlements.assertSeatAvailable(context.organizationId);

    const now = this.clock.now();
    const result = await this.users.inviteMember({
      organizationId: context.organizationId,
      email: input.email,
      name: input.name,
      role: input.role,
      team: input.team,
      userId: this.ids.generate("usr"),
      membershipId: this.ids.generate("mem"),
      at: now,
    });

    if (!result) {
      throw AppError.invalidState("membership", "already a member", "invited again");
    }

    await this.recordAudit(context, "member.invited", result.user.id, "success", {
      email: result.user.email,
      role: input.role,
    }, now);

    // A person who already has an account joins at once and needs no link.
    if (result.user.status === "invited") {
      const organization = await this.accounts.findOrganizationById(context.organizationId);
      await this.passwordResets.sendInvitation(result.user, organization?.name ?? "a team", context.origin);
    }

    return toMemberView(result.user, result.membership);
  }

  /**
   * Changes somebody's role.
   *
   * Two refusals, both about not producing a state nobody can recover from:
   * an organization must keep at least one owner, and a person must not change
   * their own role — an owner who demotes themselves by accident has no way
   * back in, because the permission they would need is the one they just gave
   * up.
   */
  async changeRole(context: ActorContext, userId: string, role: string): Promise<TeamMemberView> {
    this.requireAssignableRole(role);

    if (userId === context.actorUserId) {
      throw AppError.invalidState(
        "membership",
        "your own",
        "changed by you — ask another owner or admin",
      );
    }

    const before = await this.users.findMembership(userId, context.organizationId);
    if (!before) throw AppError.notFound("member");

    if (before.role === "owner" && role !== "owner") {
      await this.requireAnotherOwner(context.organizationId);
    }

    const now = this.clock.now();
    const membership = await this.users.updateMembershipRole(context.organizationId, userId, role);
    if (!membership) throw AppError.notFound("member");

    const user = await this.users.findById(userId);
    if (!user) throw AppError.notFound("member");

    await this.recordAudit(context, "member.role_changed", userId, "success", {
      email: user.email,
      from: before.role,
      to: role,
    }, now);

    return toMemberView(user, membership);
  }

  /**
   * Revokes access.
   *
   * Soft, so the audit trail still resolves who held what, and immediate: every
   * session the person holds is cut in the same operation. Leaving them alive
   * would give a removed member the remainder of their access token inside the
   * tenant.
   */
  async removeMember(context: ActorContext, userId: string): Promise<void> {
    if (userId === context.actorUserId) {
      throw AppError.invalidState("membership", "your own", "removed by you");
    }

    const membership = await this.users.findMembership(userId, context.organizationId);
    if (!membership) throw AppError.notFound("member");

    if (membership.role === "owner") await this.requireAnotherOwner(context.organizationId);

    const now = this.clock.now();
    const removed = await this.users.revokeMembership(context.organizationId, userId, now);
    if (!removed) throw AppError.notFound("member");

    // Belt and braces: the Postgres adapter cuts sessions inside its own
    // transaction, and this covers the memory adapter, which deliberately owns
    // memberships only.
    await this.sessions.revokeAllForUser(userId, now);

    const user = await this.users.findById(userId);
    await this.recordAudit(context, "member.removed", userId, "success", {
      email: user?.email ?? "unknown",
      role: membership.role,
    }, now);
  }

  /**
   * Clears a member's second factor so they can enrol again.
   *
   * Their sessions in this organization are cut: if the organization requires
   * MFA, the next sign-in is an enrolment challenge rather than a lingering
   * session that skipped it.
   */
  async resetMfa(context: ActorContext, userId: string): Promise<TeamMemberView> {
    if (userId === context.actorUserId) {
      throw new AppError(
        "invalid_state",
        "Reset somebody else's MFA from here",
        409,
        "To remove the second factor from your own account, disable it in security settings.",
      );
    }

    const membership = await this.users.findMembership(userId, context.organizationId);
    if (!membership) throw AppError.notFound("member");

    const user = await this.users.findById(userId);
    if (!user) throw AppError.notFound("member");
    if (!user.mfaEnabled) {
      throw AppError.invalidState("account", "without a second factor", "reset");
    }

    const now = this.clock.now();
    await this.mfa.disable(userId, now);
    await this.sessions.revokeAllForUserInOrganization(userId, context.organizationId, now);

    const after = await this.users.findById(userId);
    await this.recordAudit(context, "member.mfa_reset", userId, "success", {
      email: user.email,
    }, now);

    return toMemberView(after ?? { ...user, mfaEnabled: false }, membership);
  }

  /** Refuses a role outside the authorization table, rather than storing a typo. */
  private requireAssignableRole(role: string): void {
    if (!isRole(role)) {
      throw AppError.validation("Unknown role", `Roles are: ${ROLES.join(", ")}.`);
    }
  }

  /**
   * An organization must never be left without an owner.
   *
   * Nobody would then be able to manage members, billing or integrations, and
   * no support call can fix that from outside.
   */
  private async requireAnotherOwner(organizationId: string): Promise<void> {
    const owners = await this.users.countActiveOwners(organizationId);
    if (owners <= 1) {
      throw AppError.invalidState(
        "organization",
        "its only owner",
        "left without one — promote somebody else first",
      );
    }
  }

  /** Same as `recordAudit`, for a resource that is not a membership. */
  private async recordAuditFor(
    context: ActorContext,
    action: string,
    resourceId: string,
    resourceType: string,
    metadata: Record<string, string>,
    at: number,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action,
        resourceType,
        resourceId,
        status: "success",
        ip: context.origin.ip,
        userAgent: context.origin.userAgent,
        requestId: context.origin.requestId,
        metadata,
        occurredAt: at,
      });
    } catch {
      // An audit sink must never fail the request it describes.
    }
  }

  private async recordAudit(
    context: ActorContext,
    action: string,
    resourceId: string,
    status: "success" | "failure" | "denied",
    metadata: Record<string, string>,
    at: number,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action,
        resourceType: "membership",
        resourceId,
        status,
        ip: context.origin.ip,
        userAgent: context.origin.userAgent,
        requestId: context.origin.requestId,
        metadata,
        occurredAt: at,
      });
    } catch {
      // An audit sink must never fail the request it describes.
    }
  }

  /**
   * The organizations this session can act in.
   *
   * A list of one, today: a session is issued for exactly one organization, and
   * returning anything else would be describing tenants the caller is not
   * currently authenticated against. The shape is a list because the console
   * renders a switcher, and because a person may hold several memberships.
   */
  async organizations(organizationId: string): Promise<OrganizationView[]> {
    const organization = await this.accounts.findOrganizationById(organizationId);
    if (!organization) throw AppError.notFound("organization");

    const members = await this.users.listOrganizationMembers(organizationId);

    return [
      {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        plan: organization.plan,
        region: organization.region,
        memberCount: members.length,
      },
    ];
  }

  async members(organizationId: string, search?: string): Promise<TeamMemberView[]> {
    const members = await this.users.listOrganizationMembers(organizationId);
    const needle = search?.trim().toLowerCase();

    return members
      .filter(
        ({ user }) =>
          needle === undefined ||
          user.name.toLowerCase().includes(needle) ||
          user.email.toLowerCase().includes(needle),
      )
      .map(({ user, membership }) => toMemberView(user, membership));
  }

  /**
   * The permission matrix, derived from the authorization table itself.
   *
   * Not a copy. `ROLE_PERMISSIONS` is the same object the guard consults on
   * every request, so a matrix on screen that says an operator may approve a
   * recommendation and an API that refuses it cannot disagree — there is only
   * one table.
   */
  permissions(): PermissionRowView[] {
    return PERMISSIONS.map((key) => ({
      key,
      ...PERMISSION_COPY[key],
      roles: Object.fromEntries(
        ROLES.map((role) => [role, ROLE_PERMISSIONS[role].includes(key)]),
      ) as Record<Role, boolean>,
    }));
  }

  async apiKeysFor(organizationId: string): Promise<ApiKeyView[]> {
    const keys = await this.apiKeys.listForOrganization(organizationId);

    // Mapped field by field rather than spread: a spread would carry whatever
    // the record gains next, and what it might gain is a secret.
    return keys.map((key) => ({
      id: key.id,
      name: key.name,
      prefix: key.prefix,
      scopes: key.scopes,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      expiresAt: key.expiresAt,
      revokedAt: key.revokedAt,
    }));
  }

  async webhooksFor(organizationId: string): Promise<WebhookView[]> {
    const records = await this.webhooks.listForOrganization(organizationId);
    return records.map(toWebhookView);
  }

  /**
   * Registers a destination for raised signals.
   *
   * The signing secret is minted here and never returned. For a generic endpoint
   * it is what the receiver verifies the HMAC with, so it is shown once in this
   * reply and nowhere after — same rule as an integration's webhook secret.
   *
   * Slack and Teams do not use it: their incoming-webhook URL *is* the
   * credential, which is why that URL is write-only in this API and why losing
   * it means creating a new one at the provider rather than reading it back.
   */
  async createWebhook(
    context: ActorContext,
    input: { name?: string; url: string; format: WebhookFormat; events?: string[] },
  ): Promise<{ webhook: WebhookView; url: string; signingSecret: string | null }> {
    const { organizationId } = context;

    await this.entitlements.assertFeature(organizationId, "webhookAccess");
    await assertPublicHttpsUrl(input.url);

    const secret = randomBytes(32).toString("base64url");
    const now = this.clock.now();

    const webhook = await this.webhooks.create({
      id: this.ids.generate("whk"),
      organizationId,
      name: input.name?.trim() || hostnameOf(input.url),
      url: input.url,
      format: input.format,
      events: input.events?.length ? input.events : [SIGNAL_RAISED],
      secret,
      createdAt: now,
    });

    await this.recordWebhookAudit(
      context,
      "webhook.created",
      webhook.id,
      { name: webhook.name, format: webhook.format, host: hostnameOf(webhook.url) },
      now,
    );

    // Only a generic receiver has anything to do with it. The full URL is
    // returned once: Slack and Teams incoming-webhook paths are credentials.
    return { webhook: toWebhookView(webhook), url: webhook.url, signingSecret: input.format === "generic" ? secret : null };
  }

  async updateWebhook(
    context: ActorContext,
    id: string,
    patch: { name?: string; url?: string; format?: WebhookFormat; events?: string[]; state?: WebhookState },
  ): Promise<WebhookView> {
    if (patch.url !== undefined) await assertPublicHttpsUrl(patch.url);

    const updated = await this.webhooks.update(context.organizationId, id, patch);
    if (!updated) throw AppError.notFound("webhook");

    await this.recordWebhookAudit(
      context,
      "webhook.updated",
      id,
      { fields: Object.keys(patch).sort().join(",") },
      this.clock.now(),
    );

    return toWebhookView(updated);
  }

  async removeWebhook(context: ActorContext, id: string): Promise<void> {
    const removed = await this.webhooks.remove(context.organizationId, id);
    if (!removed) throw AppError.notFound("webhook");

    await this.recordWebhookAudit(
      context,
      "webhook.deleted",
      id,
      {},
      this.clock.now(),
    );
  }

  private async recordWebhookAudit(
    context: ActorContext,
    action: string,
    resourceId: string,
    metadata: Record<string, string>,
    at: number,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action,
        resourceType: "webhook",
        resourceId,
        status: "success",
        ip: context.origin.ip,
        userAgent: context.origin.userAgent,
        requestId: context.origin.requestId,
        metadata,
        occurredAt: at,
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }

  /**
   * What the organization has configured, and what of it actually applies.
   *
   * `enforced` is returned alongside the values so the console can render the
   * difference rather than implying every switch does something. Retention
   * days are the effective window (`min(stored, plan cap)`), not a stored
   * value the worker would ignore.
   */
  async settingsFor(organizationId: string): Promise<SettingsView> {
    const settings = await this.settings.find(organizationId);
    return this.toSettingsView(organizationId, settings);
  }

  async updateSettings(
    context: ActorContext,
    changes: {
      sessionIdleMinutes?: number;
      requireMfa?: boolean;
      eventRetentionDays?: number;
      signalRetentionDays?: number;
      allowedCidrs?: string[];
    },
  ): Promise<SettingsView> {
    const now = this.clock.now();
    const before = await this.settings.find(context.organizationId);

    if (changes.allowedCidrs !== undefined) {
      const canonical = canonicalizeCidrs(changes.allowedCidrs);
      if (!canonical) {
        throw AppError.validation(
          "Invalid IP allowlist",
          "Each entry must be an IPv4 or IPv6 address, optionally with a prefix length.",
        );
      }
      changes = { ...changes, allowedCidrs: canonical };
    }

    if (changes.eventRetentionDays !== undefined) {
      await this.entitlements.clampRetentionDays(
        context.organizationId,
        "event",
        changes.eventRetentionDays,
      );
    }
    if (changes.signalRetentionDays !== undefined) {
      await this.entitlements.clampRetentionDays(
        context.organizationId,
        "signal",
        changes.signalRetentionDays,
      );
    }

    if (changes.requireMfa === true && !before.requireMfa) {
      const actor = await this.users.findById(context.actorUserId);
      if (!actor?.mfaEnabled) {
        throw new AppError(
          "invalid_state",
          "Enable a second factor on your own account first",
          409,
          "Requiring MFA for the organization while you have none would lock you out of the setting that turns it off.",
        );
      }
    }

    const updated = await this.settings.update(context.organizationId, changes, now);

    if (changes.requireMfa === true && !before.requireMfa) {
      const members = await this.users.listOrganizationMembers(context.organizationId);
      for (const { user } of members) {
        if (!user.mfaEnabled) {
          await this.sessions.revokeAllForUserInOrganization(user.id, context.organizationId, now);
        }
      }
    }

    const metadata: Record<string, string> = {};
    if (changes.sessionIdleMinutes !== undefined) {
      metadata.sessionIdleMinutes = `${before.sessionIdleMinutes} -> ${updated.sessionIdleMinutes}`;
    }
    if (changes.requireMfa !== undefined) {
      metadata.requireMfa = `${before.requireMfa} -> ${updated.requireMfa}`;
    }
    if (changes.eventRetentionDays !== undefined) {
      metadata.eventRetentionDays = `${before.eventRetentionDays} -> ${updated.eventRetentionDays}`;
    }
    if (changes.signalRetentionDays !== undefined) {
      metadata.signalRetentionDays = `${before.signalRetentionDays} -> ${updated.signalRetentionDays}`;
    }
    if (changes.allowedCidrs !== undefined) {
      metadata.allowedCidrs = `${before.allowedCidrs.join(",") || "(open)"} -> ${updated.allowedCidrs.join(",") || "(open)"}`;
    }

    await this.recordAuditFor(context, "settings.changed", context.organizationId, "organization", metadata, now);

    return this.toSettingsView(context.organizationId, updated);
  }

  private async toSettingsView(
    organizationId: string,
    settings: OrganizationSettingsRecord,
  ): Promise<SettingsView> {
    const [entitlements, usage, effective] = await Promise.all([
      this.entitlements.snapshot(organizationId),
      this.entitlements.usage(organizationId),
      this.entitlements.effectiveRetention(organizationId, settings),
    ]);
    return {
      ...settings,
      ...effective,
      enforced: ENFORCED_SETTINGS,
      entitlements,
      usage,
    };
  }

  async auditPage(
    organizationId: string,
    filters: AuditFilters,
    limit: number,
    cursor?: string,
  ): Promise<AuditPage> {
    return this.audit.page(organizationId, filters, limit, cursor);
  }
}

/**
 * One member row, in the console's vocabulary.
 *
 * Shared by the listing and by every mutation that returns the person it
 * changed, so a row cannot mean one thing on the team page and another in the
 * response to the action that produced it.
 */
function toMemberView(user: UserRecord, membership: MembershipRecord): TeamMemberView {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    initials: initialsOf(user.name),
    role: membership.role,
    avatarTone: user.avatarTone,
    // The membership's status, not the user's: the same person may be active in
    // one organization and suspended in another, and the team page is asking
    // about this one.
    status: membership.status,
    team: membership.team,
    mfaEnabled: user.mfaEnabled,
    lastActiveAt: user.lastActiveAt,
    joinedAt: membership.joinedAt,
  };
}

/**
 * Two initials from a display name.
 *
 * Derived rather than stored so it cannot drift from the name beside it.
 */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function toWebhookView(record: WebhookRecord): WebhookView {
  const { url, ...rest } = record;
  return { ...rest, urlHost: hostnameOf(url) };
}
