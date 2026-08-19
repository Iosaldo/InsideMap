import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { ApiKeyAuthenticator } from "./api-key.authenticator";
import { permissionsForRole, scopesForRole, type Permission } from "./authorization";
import {
  ALLOWED_PRINCIPALS,
  IS_PUBLIC,
  REQUIRED_PERMISSIONS,
  REQUIRED_SCOPES,
} from "./decorators";
import { TokenService } from "./token.service";
import {
  TENANT_CONTEXT_KEY,
  type AuthenticatedRequest,
  type PrincipalKind,
  type TenantContext,
} from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import {
  CLOCK,
  SESSION_REPOSITORY,
  USER_REPOSITORY,
  type Clock,
  type SessionRepository,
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
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only HTTP is guarded here; the worker has no request to authenticate and
    // must not be blocked by a guard that assumes one.
    if (context.getType() !== "http") return true;

    if (this.metadata<boolean>(context, IS_PUBLIC) === true) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenant = await this.authenticate(request);

    this.enforcePrincipal(context, tenant);
    this.enforceScopes(context, tenant);
    this.enforcePermissions(context, tenant);

    // The only place tenant context is created for a first-party request.
    request[TENANT_CONTEXT_KEY] = tenant;
    return true;
  }

  private async authenticate(request: AuthenticatedRequest): Promise<TenantContext> {
    const presentedKey = this.apiKeys.extract(request);
    if (presentedKey) return this.apiKeys.authenticate(presentedKey);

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
  ): Promise<TenantContext> {
    const now = this.clock.now();
    const claims = this.tokens.verifyAccessToken(token, now);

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
      // Losing access to a tenant is an authentication failure for that tenant,
      // not a permission problem inside it.
      throw AppError.unauthenticated("The account has no access to this organization.");
    }

    void this.users.touchLastActive(user.id, now).catch(() => undefined);
    void request; // reserved: per-request session telemetry attaches here.

    return {
      organizationId: membership.organizationId,
      kind: "user",
      userId: user.id,
      sessionId: session.id,
      // The stored role wins over the one in the token, which may predate a
      // demotion.
      role: membership.role,
      scopes: scopesForRole(membership.role),
    };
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
