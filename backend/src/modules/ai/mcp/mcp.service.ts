import { Injectable, Logger } from "@nestjs/common";

import type { TenantContext } from "../../auth/tenant-context";
import { AiToolsService } from "../ai.tools";

/**
 * Model Context Protocol over JSON-RPC, so a client other than the console
 * can call the same read-only tools the assistant uses.
 *
 * The tenant never comes from the JSON-RPC body. The HTTP layer has already
 * authenticated the caller; every `tools/call` runs inside that tenant.
 */

const PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL = PROTOCOL_VERSIONS[1];

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(private readonly tools: AiToolsService) {}

  /**
   * One JSON-RPC message, or a batch. A notification (no `id`) yields `null`
   * so the HTTP layer can answer without a body.
   */
  async handle(
    body: unknown,
    tenant: TenantContext,
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(body)) {
      if (body.length === 0) {
        return failure(null, -32600, "Invalid request");
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of body) {
        const response = await this.one(item, tenant);
        if (response) responses.push(response);
      }
      return responses.length > 0 ? responses : null;
    }
    return this.one(body, tenant);
  }

  private async one(body: unknown, tenant: TenantContext): Promise<JsonRpcResponse | null> {
    if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return failure(idOf(body), -32600, "Invalid request");
    }

    const id = idOf(body);
    const notification = !Object.prototype.hasOwnProperty.call(body, "id");

    try {
      const result = await this.dispatch(body.method, body.params, tenant);
      if (notification) return null;
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (error instanceof McpError) {
        if (notification) return null;
        return failure(id, error.code, error.message);
      }
      this.logger.warn(
        `MCP ${body.method} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (notification) return null;
      return failure(id, -32603, "Internal error");
    }
  }

  private async dispatch(method: string, params: unknown, tenant: TenantContext): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "notifications/initialized":
      case "initialized":
        return {};
      case "ping":
        return {};
      case "tools/list":
        return { tools: this.listTools() };
      case "tools/call":
        return this.callTool(params, tenant);
      default:
        throw new McpError(-32601, `Method not found: ${method}`);
    }
  }

  private initialize(params: unknown): unknown {
    const requested = isRecord(params) ? params.protocolVersion : undefined;
    const protocolVersion =
      typeof requested === "string" &&
      (PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : DEFAULT_PROTOCOL;

    return {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "InsideMap", version: "0.1.0" },
    };
  }

  private listTools(): Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }> {
    return this.tools.definitions().map((tool) => ({
      name: tool.function.name,
      description: tool.function.description,
      inputSchema: tool.function.parameters,
    }));
  }

  private async callTool(params: unknown, tenant: TenantContext): Promise<unknown> {
    if (!isRecord(params) || typeof params.name !== "string" || params.name.length === 0) {
      throw new McpError(-32602, "tools/call requires a tool name");
    }
    if (params.arguments !== undefined && !isRecord(params.arguments)) {
      throw new McpError(-32602, "tools/call arguments must be an object");
    }

    const executed = await this.tools.execute(
      params.name,
      JSON.stringify(params.arguments ?? {}),
      { tenant, logger: this.logger },
    );

    return {
      content: [{ type: "text", text: executed.content }],
      isError: executed.summary.startsWith("error:"),
    };
  }
}

class McpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function failure(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function idOf(body: unknown): string | number | null {
  if (!isRecord(body)) return null;
  const id = body.id;
  if (typeof id === "string" || typeof id === "number" || id === null) return id;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
