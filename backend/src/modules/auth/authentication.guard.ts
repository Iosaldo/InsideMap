import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { ApiKeyAuthenticator } from "./api-key.authenticator";
import { permissionsForRole, scopesForRole, type Permission } from "./authorization";
import {
  ALLOWED_PRINCIPALS,
  ALLOW_UNVERIFIED,
  IS_PUBLIC,
  REQUIRED_PERMISSIONS,
  REQUIRED_SCOPES,
} from "./decorators";
import { IpAllowlistService } from "./ip-allowlist.service";
import { emailVerificationIsEnforced } from "./email-verification";
import { TokenService } from "./token.service";
import {
  TENANT_CONTEXT_KEY,
  type AuthenticatedRequest,
  type PrincipalKind,
  type TenantContext,
} from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import { runWithRls } from "../../infrastructure/prisma/rls-context";
import { AppConfigService } from "../../config/config.service";
import {
  CLOCK,
  EMAIL_SENDER,
  SESSION_REPOSITORY,
  USER_REPOSITORY,
  type Clock,
  type EmailSender,
  type SessionRepository,
  type UserRecord,
  type UserRepository,
} from "../../ports";

/**
 * The single authentication and authorization gate.
 *
 * Registered globally (see `AppModule`), so every route is protected unless it
 * says otherwise with `@Public()`. Default-deny is the whole point: a new
 * controller merged on a busy afternoon is protected because nobody had to
 * remember to protect it, and the set of exposed endpoints is a grep away.
 *
 * Two credentials are accepted and resolved onto one `TenantContext`:
 *
 *  - an API key, whose scopes are stored on the credential; and
 *  - a session access token, whose scopes are derived from the caller's role in
 *    the organization the token names.
 *
 * The membership is re-read on every request rather than trusted from the
 * token. That is one indexed lookup, and it buys immediate effect for a role
 * change or a revocation — a token that stays authoritative for its full
 * lifetime means a removed operator keeps their access until it expires.
 */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: ApiKeyAuthenticator,
    private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly ipAllowlist: IpAllowlistService,
    private readonly config: AppConfigService,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only HTTP is guarded here; the worker has no request to authenticate and
    // must not be blocked by a guard that assumes one.
    if (context.getType() !== "http") return true;

    if (this.metadata<boolean>(context, IS_PUBLIC) === true) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const { tenant, user } = await this.authenticate(request);

    this.enforcePrincipal(context, tenant);
    await this.enforceEmailVerification(context, tenant, user);
    await this.enforceIpAllowlist(request, tenant);
    this.enforceScopes(context, tenant);
    this.enforcePermissions(context, tenant);

    request[TENANT_CONTEXT_KEY] = tenant;
    return true;
  }

  private async authenticate(
    request: AuthenticatedRequest,
  ): Promise<{ tenant: TenantContext; user: UserRecord | null }> {
    const presentedKey = this.apiKeys.extract(request);
    if (presentedKey) {
      return { tenant: await this.apiKeys.authenticate(presentedKey), user: null };
    }

    const bearer = this.extractBearer(request);
    if (!bearer) {
      throw AppError.unauthenticated(
        "Provide a session token via the Authorization header, or an API key via X-API-Key.",
      );
    }

    return this.authenticateSession(bearer, request);
  }

  private async authenticateSession(
    token: string,
    request: AuthenticatedRequest,
  ): Promise<{ tenant: TenantContext; user: UserRecord }> {
    void request;
    const now = this.clock.now();
    const claims = this.tokens.verifyAccessToken(token, now);

    return runWithRls({ organizationId: claims.org, userId: claims.sub }, () =>
      this.loadSession(claims, now),
    );
  }

  private async loadSession(
    claims: { sid: string; sub: string; org: string },
    now: number,
  ): Promise<{ tenant: TenantContext; user: UserRecord }> {
    // Signature and expiry are not enough: the session behind the token may
    // have been revoked by a logout, a password change, or a refresh-token
    // reuse that we treated as theft.
    const session = await this.sessions.findById(claims.sid);
    if (!session || session.revokedAt !== null || session.expiresAt <= now) {
      throw AppError.unauthenticated("The session is no longer active.");
    }
    if (session.userId !== claims.sub || session.organizationId !== claims.org) {
      throw AppError.unauthenticated("The session is no longer active.");
    }

    const user = await this.users.findById(claims.sub);
    if (!user || user.status !== "active") {
      throw AppError.unauthenticated("The account is not active.");
    }

    const membership = await this.users.findMembership(user.id, claims.org);
    if (!membership || membership.status !== "active") {
      throw AppError.unauthenticated("The account has no access to this organization.");
    }

    void this.users.touchLastActive(user.id, now).catch(() => undefined);

    const tenant: TenantContext = {
      organizationId: membership.organizationId,
      kind: "user",
      userId: user.id,
      sessionId: session.id,
      role: membership.role,
      scopes: scopesForRole(membership.role),
    };

    return { tenant, user };
  }

  /**
   * Unverified humans may only hit the routes that let them learn they are
   * stuck, ask for a new link, and leave. API keys skip this: collectors are
   * not people, and ingest must not wait on an inbox.
   */
  private async enforceEmailVerification(
    context: ExecutionContext,
    tenant: TenantContext,
    loaded: UserRecord | null,
  ): Promise<void> {
    if (tenant.kind !== "user" || !tenant.userId) return;
    if (!emailVerificationIsEnforced(this.email, this.config)) return;
    if (this.metadata<boolean>(context, ALLOW_UNVERIFIED) === true) return;

    const user = loaded ?? (await this.users.findById(tenant.userId));
    if (!user || user.emailVerifiedAt !== null) return;

    throw AppError.emailNotVerified();
  }

  /**
   * Sessions and first-party API keys must come from an allowed address when
   * the organization has set a list. Public webhook routes never reach this
   * guard — they authenticate by HMAC instead.
   */
  private async enforceIpAllowlist(
    request: AuthenticatedRequest,
    tenant: TenantContext,
  ): Promise<void> {
    if (tenant.kind !== "user" && tenant.kind !== "api-key") return;
    await this.ipAllowlist.assertAllowed(tenant.organizationId, request.ip ?? null);
  }

  private extractBearer(request: AuthenticatedRequest): string | null {
    const authorization = request.headers.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;

    const token = authorization.slice("Bearer ".length).trim();
    return token.length > 0 ? token : null;
  }

  private enforcePrincipal(context: ExecutionContext, tenant: TenantContext): void {
    const allowed = this.metadata<PrincipalKind[]>(context, ALLOWED_PRINCIPALS);
    if (!allowed?.length || allowed.includes(tenant.kind)) return;

    throw AppError.permissionDenied(
      tenant.kind === "api-key"
        ? "this action, which requires a signed-in user rather than an API key"
        : "this action, which requires an API key",
    );
  }

  private enforceScopes(context: ExecutionContext, tenant: TenantContext): void {
    const required = this.metadata<string[]>(context, REQUIRED_SCOPES);
    if (!required?.length) return;

    const granted = new Set(tenant.scopes);
    const missing = required.filter((scope) => !granted.has(scope) && !granted.has("*"));
    if (missing.length > 0) throw AppError.permissionDenied(missing.join(", "));
  }

  private enforcePermissions(context: ExecutionContext, tenant: TenantContext): void {
    const required = this.metadata<Permission[]>(context, REQUIRED_PERMISSIONS);
    if (!required?.length) return;

    // Permissions are a property of a role, so a machine credential satisfies
    // them only through the wildcard scope an operator has to grant it
    // deliberately — a key never silently inherits an administrator's rights.
    if (tenant.kind === "api-key") {
      if (tenant.scopes.includes("*")) return;
      throw AppError.permissionDenied(required.join(", "));
    }

    const held = new Set<string>(permissionsForRole(tenant.role ?? ""));
    const missing = required.filter((permission) => !held.has(permission));
    if (missing.length > 0) throw AppError.permissionDenied(missing.join(", "));
  }

  private metadata<T>(context: ExecutionContext, key: string): T | undefined {
    return this.reflector.getAllAndOverride<T | undefined>(key, [
      context.getHandler(),
      context.getClass(),
    ]);
  }
}
