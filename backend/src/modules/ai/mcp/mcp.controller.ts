import { Body, Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import { RequireScopes } from "../../auth/decorators";
import { Tenant, type TenantContext } from "../../auth/tenant-context";
import { McpService } from "./mcp.service";
import { AiRateLimitGuard } from "../governance/ai-rate-limit.guard";

/**
 * HTTP transport for the Model Context Protocol.
 *
 * Clients that already hold a console session or an API key POST JSON-RPC
 * here. The same scopes as `/ai/chat` apply, because the tools read signals,
 * processes and events. Nothing in the body can choose the organization.
 */
@ApiTags("ai")
@Controller("ai")
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Post("mcp")
  @HttpCode(200)
  @UseGuards(AiRateLimitGuard)
  @RequireScopes("signals:read", "processes:read", "events:read")
  @ApiOperation({
    summary: "Model Context Protocol (JSON-RPC)",
    description:
      "Speaks MCP `initialize`, `tools/list` and `tools/call` over HTTP. " +
      "Tool calls reuse the assistant's read-only tools and the caller's tenant. " +
      "A notification (a request without `id`) is accepted and returns an empty body.",
  })
  @ApiResponse({ status: 200, description: "JSON-RPC response, or an empty body for a notification." })
  async rpc(@Tenant() tenant: TenantContext, @Body() body: unknown): Promise<unknown> {
    return (await this.mcp.handle(body, tenant)) ?? {};
  }
}
