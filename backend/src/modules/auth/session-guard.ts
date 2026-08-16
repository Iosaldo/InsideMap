import {
  CanActivate,
  Injectable,
  SetMetadata,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { AppError } from "../../common/errors/app-error";
import { resolveAccessSecret } from "./access-secret";
import { AppConfigService } from "../../config/config.service";
import { roleHasPermission, type Permission, type Role } from "../../domain/identity/permissions";
import { verifyAccessToken } from "../../domain/identity/tokens";

/**
 * The session guard: authenticate the bearer token, then authorize the role.
 *
 * Authorization is declared on the handler and enforced here, never inline in a
 * controller. That is what makes it possible to state what an endpoint requires
 * by reading one decorator, and what stops an endpoint from being added with no
 * check at all because the author forgot.
 *
 * Verification is by signature only — no database round trip. The cost of that
 * choice is staleness: a role changed a minute ago is not visible until the
 * access token expires. It is bounded by the access TTL, which is why that TTL
 * is minutes, and why anything that must revoke immediately hangs off the
 * refresh token instead.
 */

export const REQUIRED_PERMISSIONS = "requiredPermissions";
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

export const SESSION_KEY = Symbol("session");

export interface SessionPrincipal {
  userId: string;
  organizationId: string;
  role: Role;
  email: string;
  name: string;
}

export interface SessionRequest {
  headers: Record<string, unknown>;
  [SESSION_KEY]?: SessionPrincipal;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: AppConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SessionRequest>();

    const token = extractBearer(request);
    if (!token) throw AppError.unauthenticated("Provide a session token.");

    const claims = verifyAccessToken(token, resolveAccessSecret(this.config));

    // Expired and forged are reported identically. The difference is useful to
    // somebody probing for a signing key and to nobody else.
    if (!claims) throw AppError.unauthenticated("The session token is not valid.");

    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(
      REQUIRED_PERMISSIONS,
      [context.getHandler(), context.getClass()],
    );

    if (required?.length) {
      const missing = required.filter(
        (permission) => !roleHasPermission(claims.role, permission),
      );
      if (missing.length > 0) throw AppError.permissionDenied(missing.join(", "));
    }

    request[SESSION_KEY] = {
      userId: claims.sub,
      organizationId: claims.organizationId,
      role: claims.role,
      email: claims.email,
      name: claims.name,
    };

    return true;
  }
}

function extractBearer(request: SessionRequest): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string") return null;
  if (!authorization.startsWith("Bearer ")) return null;

  const token = authorization.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

/** Reads the principal the guard established. Never constructs one. */
export function sessionOf(request: SessionRequest): SessionPrincipal {
  const session = request[SESSION_KEY];
  // Unreachable behind the guard; thrown rather than asserted so that a handler
  // wired up without it fails closed instead of running unauthenticated.
  if (!session) throw AppError.unauthenticated("No session on this request.");
  return session;
}
