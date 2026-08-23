import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AllowPrincipals } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import {
  CLOCK,
  NOTIFICATION_REPOSITORY,
  type Clock,
  type NotificationRecord,
  type NotificationRepository,
} from "../../ports";

/**
 * In-app notifications.
 *
 * Restricted to human principals: a notification is addressed to a person, and
 * there is no sensible answer to "what are this API key's notifications".
 *
 * No permission decorator, deliberately. Seeing your own notifications is not a
 * privilege an administrator grants — it is what having an account means — and
 * the repository already scopes every query to the caller's own id plus the
 * tenant-wide ones.
 *
 * There is no create route. Notifications are raised by the platform when
 * something happens; an endpoint that let a client post one would let any member
 * fabricate an alert that looks like it came from detection.
 */

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const idSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/);

@ApiTags("notifications")
@Controller("notifications")
@AllowPrincipals("user")
export class NotificationsController {
  constructor(
    @Inject(NOTIFICATION_REPOSITORY) private readonly notifications: NotificationRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Notifications for the signed-in person",
    description: "Those addressed to them, plus any addressed to the whole organization.",
  })
  @ApiResponse({ status: 200, description: "Notifications, newest first." })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<NotificationRecord[]>> {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid query", issues(parsed.error));

    return success(
      await this.notifications.listForUser(
        tenant.organizationId,
        requireUser(tenant),
        parsed.data.limit,
      ),
      meta(request),
    );
  }

  /**
   * Declared before `:id/read` has a chance to swallow it — `read-all` is a
   * literal segment and would otherwise match the parameterised route.
   */
  @Post("read-all")
  @HttpCode(200)
  @ApiOperation({ summary: "Mark everything visible to this person as read" })
  @ApiResponse({ status: 200, description: "The updated list." })
  async readAll(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<NotificationRecord[]>> {
    const userId = requireUser(tenant);
    await this.notifications.markAllRead(tenant.organizationId, userId, this.clock.now());

    // The updated list is returned rather than a count: the console replaces its
    // state with the response, and a count would leave it guessing.
    return success(
      await this.notifications.listForUser(tenant.organizationId, userId, 50),
      meta(request),
    );
  }

  @Post(":id/read")
  @HttpCode(200)
  @ApiOperation({
    summary: "Mark one notification as read",
    description:
      "404 when the notification is not visible to this person — including one " +
      "addressed to a colleague, which must not be clearable by anyone else.",
  })
  @ApiResponse({ status: 200, description: "The updated list." })
  @ApiResponse({ status: 404, description: "Not visible to this person." })
  async markRead(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<NotificationRecord[]>> {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw AppError.validation("Invalid notification id", issues(parsed.error));

    const userId = requireUser(tenant);
    const marked = await this.notifications.markRead(
      tenant.organizationId,
      userId,
      parsed.data,
      this.clock.now(),
    );

    if (!marked) throw AppError.notFound("notification");

    return success(
      await this.notifications.listForUser(tenant.organizationId, userId, 50),
      meta(request),
    );
  }
}

function requireUser(tenant: TenantContext): string {
  if (!tenant.userId) throw AppError.unauthenticated("Notifications belong to a person.");
  return tenant.userId;
}

function issues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
