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
 * The type is therefore only ever constructed by the guard, and handlers can
 * reach it only through the `@Tenant()` decorator below.
 */
export interface TenantContext {
  organizationId: string;
  apiKeyId: string;
  scopes: string[];
}

/** Property name under which the guard stashes the context on the request. */
export const TENANT_CONTEXT_KEY = "insightosTenant" as const;

export interface AuthenticatedRequest extends Request {
  [TENANT_CONTEXT_KEY]?: TenantContext;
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
