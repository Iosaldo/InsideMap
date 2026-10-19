import { describe, expect, it, vi } from "vitest";

import type { TenantContext } from "../../auth/tenant-context";
import type { AiToolsService } from "../ai.tools";
import { McpService } from "./mcp.service";

const tenant = { organizationId: "org_1" } as TenantContext;

function service(tools: Partial<AiToolsService>): McpService {
  return new McpService(tools as AiToolsService);
}

describe("McpService", () => {
  it("negotiates a supported protocol and advertises tools", async () => {
    const mcp = service({ definitions: () => [], execute: vi.fn() });

    await expect(
      mcp.handle(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        },
        tenant,
      ),
    ).resolves.toMatchObject({
      id: 1,
      result: {
        protocolVersion: "2025-03-26",
        serverInfo: { name: "InsideMap" },
        capabilities: { tools: { listChanged: false } },
      },
    });
  });

  it("lists the assistant tools with their JSON schema", async () => {
    const mcp = service({
      definitions: () => [
        {
          type: "function",
          function: {
            name: "listSignals",
            description: "Open signals",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      execute: vi.fn(),
    });

    const response = await mcp.handle({ jsonrpc: "2.0", id: "a", method: "tools/list" }, tenant);
    expect(response).toMatchObject({
      result: {
        tools: [
          {
            name: "listSignals",
            description: "Open signals",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    });
  });

  it("calls a tool inside the authenticated tenant and never trusts a body org id", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: JSON.stringify({ score: 80 }),
      summary: "health=ok",
    });
    const mcp = service({ definitions: () => [], execute });

    const response = await mcp.handle(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "getOperationalHealth",
          arguments: { organizationId: "someone-else" },
        },
      },
      tenant,
    );

    expect(execute).toHaveBeenCalledWith(
      "getOperationalHealth",
      JSON.stringify({ organizationId: "someone-else" }),
      expect.objectContaining({ tenant }),
    );
    expect(response).toMatchObject({
      result: {
        isError: false,
        content: [{ type: "text", text: JSON.stringify({ score: 80 }) }],
      },
    });
  });

  it("marks a refused tool call as an MCP error result", async () => {
    const mcp = service({
      definitions: () => [],
      execute: vi.fn().mockResolvedValue({
        content: JSON.stringify({ error: "Unknown tool: nope" }),
        summary: "error: Unknown tool: nope",
      }),
    });

    await expect(
      mcp.handle(
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nope" } },
        tenant,
      ),
    ).resolves.toMatchObject({ result: { isError: true } });
  });

  it("rejects an unknown method and ignores a notification", async () => {
    const mcp = service({ definitions: () => [], execute: vi.fn() });

    await expect(
      mcp.handle({ jsonrpc: "2.0", id: 4, method: "resources/list" }, tenant),
    ).resolves.toMatchObject({ error: { code: -32601 } });

    await expect(
      mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" }, tenant),
    ).resolves.toBeNull();
  });
});
