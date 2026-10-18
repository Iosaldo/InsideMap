import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

import { AppError } from "../../common/errors/app-error";

/**
 * Tenant context.
 *
 * Derived from the authenticated credential and from nothing else. This is the
 * single most important invariant in a multi-tenant system: an `organizationId`
 * appearing in a request body, query string or header is attacker-controlled
 * input, and honouring it turns every endpoint into a cross-tenant read.
 *
 * The type is therefore only ever constructed by an authentication guard, and
 * handlers can reach it only through the `@Tenant()` decorator below.
 */

/**
 * Which credential proved the request.
 *
 * Kept explicit because the two are not interchangeable: a machine key is
 * long-lived and scope-bound, a user session is short-lived and role-bound, and
 * some actions (rotating credentials, changing roles) must be refused to a
 * machine no matter how broad its scopes are.
 */
export type PrincipalKind = "api-key" | "user";

export interface TenantContext {
  organizationId: string;
  kind: PrincipalKind;
  /** Set when `kind` is `api-key`. */
  apiKeyId?: string;
  /**
   * The integration this delivery belongs to. Set by `WebhookGuard` when the
   * credential is a provider webhook credential, absent for a first-party key.
   *
   * Carried whole rather than as an id so ingestion can both record the delivery
   * against it and apply its correlation rules, without looking the same link up
   * again — the webhook guard already joined it to authenticate the request.
   */
  integration?: { id: string; vendor: string; externalId: string | null };
  /** Set when `kind` is `user`. */
  userId?: string;
  /** The session the access token was issued under. Set for user principals. */
  sessionId?: string;
  /** The user's role in this organization. Set for user principals. */
  role?: string;
  /**
   * Effective scopes. Granted directly for a key, derived from the role for a
   * user, so authorization checks in handlers read the same either way.
   */
  scopes: string[];
}

/** Property name under which a guard stashes the context on the request. */
export const TENANT_CONTEXT_KEY = "insightosTenant" as const;

/** Slack Events API handshake; set by `SlackWebhookGuard` before the handler. */
export const SLACK_URL_VERIFICATION_KEY = "slackUrlVerification" as const;

export interface AuthenticatedRequest extends Request {
  [TENANT_CONTEXT_KEY]?: TenantContext;
  [SLACK_URL_VERIFICATION_KEY]?: string;
  /** Raw body preserved by the JSON parser for signature verification. */
  rawBody?: Buffer;
}

export const Tenant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): TenantContext => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenant = request[TENANT_CONTEXT_KEY];

    if (!tenant) {
      // Reaching a handler without tenant context means a guard was omitted.
      // Failing loudly is the only safe response: the alternative is a handler
      // running with no tenant scope at all.
      throw AppError.unauthenticated("Tenant context missing — endpoint is not guarded.");
    }

    return tenant;
  },
);

export function hasScope(tenant: TenantContext, scope: string): boolean {
  return tenant.scopes.includes(scope) || tenant.scopes.includes("*");
}
