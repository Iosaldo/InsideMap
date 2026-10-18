import { SetMetadata } from "@nestjs/common";

import type { Permission } from "./authorization";

/**
 * Route metadata read by the global authentication guard.
 *
 * Protection is the default and is applied by a single global guard, so an
 * endpoint added tomorrow is protected without anyone remembering to protect
 * it. Exposure is therefore something you have to write down — `@Public()` — and
 * a reviewer can find every unauthenticated route in the codebase by grepping
 * for one word.
 */

export const IS_PUBLIC = "insightos:isPublic";
export const REQUIRED_SCOPES = "insightos:requiredScopes";
export const REQUIRED_PERMISSIONS = "insightos:requiredPermissions";
export const ALLOWED_PRINCIPALS = "insightos:allowedPrincipals";
export const ALLOW_UNVERIFIED = "insightos:allowUnverified";

/**
 * Opts a route out of authentication.
 *
 * Only three kinds of endpoint qualify: health probes, the login/refresh/MFA-challenge
 * routes that have no credential yet by definition, and provider webhooks — which are
 * not unauthenticated at all but authenticated by HMAC in `WebhookGuard`.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Scopes the caller must hold. Any missing scope is a 403. */
export const RequireScopes = (...scopes: string[]) => SetMetadata(REQUIRED_SCOPES, scopes);

/** Permissions the caller's role must include. Any missing permission is a 403. */
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

/**
 * Restricts a route to one kind of credential.
 *
 * Used where the credential type is part of the rule rather than an
 * implementation detail: session management is meaningless for a machine key,
 * and a long-lived key must not be able to change roles or mint other keys
 * even if its scopes would otherwise allow it.
 */
export const AllowPrincipals = (...kinds: Array<"api-key" | "user">) =>
  SetMetadata(ALLOWED_PRINCIPALS, kinds);

/**
 * Lets an unverified human session through.
 *
 * Default is to refuse everything except the three routes that exist so the
 * person can learn they are unverified, ask for a new link, and leave: `/auth/me`,
 * `/auth/verification-link`, `/auth/logout`. Leftover sessions from before
 * verification was gated land on those instead of a locked console.
 */
export const AllowUnverified = () => SetMetadata(ALLOW_UNVERIFIED, true);
