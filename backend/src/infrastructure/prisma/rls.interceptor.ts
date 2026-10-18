import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";

import { TENANT_CONTEXT_KEY, type AuthenticatedRequest } from "../../modules/auth/tenant-context";
import { rlsStorage, type RlsScope } from "./rls-context";

/**
 * Enters the tenant scope for the rest of the request, after authentication
 * has put `TenantContext` on it. The guard's own lookups run before this and
 * set the scope themselves.
 */
@Injectable()
export class RlsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenant = request[TENANT_CONTEXT_KEY];
    if (!tenant?.organizationId) return next.handle();

    const scope: RlsScope = {
      organizationId: tenant.organizationId,
      userId: tenant.kind === "user" && tenant.userId ? tenant.userId : "",
      bypass: false,
      auditUnscoped: false,
      depth: 0,
    };

    return new Observable((subscriber) => {
      rlsStorage.run(scope, () => {
        next.handle().subscribe(subscriber);
      });
    });
  }
}
