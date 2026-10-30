import { Body, Controller, Get, HttpCode, Post, Req, Res } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";

import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AiService } from "./ai.service";

/**
 * HTTP surface for the local AI assistant.
 *
 * `/ai/chat` streams Server-Sent Events: a `status` record frames each phase
 * (thinking, calling-tool, answering), `tool` records announce which tool was
 * invoked so the UI can show the trace, `token` records carry the generated
 * text, and a terminal `done` or `error` record closes the stream. SSE was
 * chosen rather than a WebSocket because it needs no bidirectional traffic and
 * works through the existing Express layer unchanged.
 */

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(16_000),
      }),
    )
    .min(1)
    .max(40),
});

@ApiTags("ai")
@Controller("ai")
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get("health")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Local AI assistant status",
    description:
      "Reports whether the local LLM runtime is reachable, which model is " +
      "configured, which tools the assistant can call, and whether the " +
      "deterministic no-LLM fallback (`AI_DETERMINISTIC_FALLBACK`) is armed. " +
      "Never 500s on a dead runtime — it reports `available: false` with a " +
      "reason, so the console can render a clear disabled state.",
  })
  async health(
    @Tenant() _tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Awaited<ReturnType<AiService["health"]>>>> {
    return success(await this.ai.health(), {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    });
  }

  @Post("chat")
  @HttpCode(200)
  @RequireScopes("signals:read", "processes:read", "events:read")
  @ApiOperation({
    summary: "Streaming AI chat with tool-calling",
    description:
      "Server-Sent Events stream. The assistant answers in Portuguese (pt-PT) " +
      "and may call read-only tools to look up signals, processes and events " +
      "before composing its reply. All tool calls run inside the caller's " +
      "tenant scope — no argument can override it. Returns a 503 with " +
      "`code: dependency_unavailable` when the local LLM is not reachable " +
      "and `AI_DETERMINISTIC_FALLBACK` is off. With the flag on, the stream " +
      "answers through the deterministic responder (`provider: deterministic`, " +
      "`degraded: true`) instead of failing.",
  })
  @ApiResponse({ status: 200, description: "SSE stream of status/tool/token/done events." })
  @ApiResponse({ status: 503, description: "Local LLM runtime unreachable or disabled." })
  async chat(
    @Tenant() tenant: TenantContext,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const parsed = chatSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw AppError.validation(
        "Invalid chat payload",
        parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
      );
    }

    // Short-circuit when neither the LLM nor the deterministic fallback can
    // answer, so the operator gets a conventional JSON error (handled by
    // `AllExceptionsFilter`) instead of an SSE stream that only carries one
    // error event — easier to spot in logs and in test runs.
    if (!this.ai.isChatAvailable()) {
      throw AppError.dependencyUnavailable(
        "Local AI is disabled. Set LLM_ENABLED=true and configure LLM_BASE_URL/LLM_MODEL.",
      );
    }

    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Disables Nginx response buffering so tokens are flushed as they arrive.
      // Harmless when the deployment is not behind Nginx.
      "X-Accel-Buffering": "no",
    });

    // Flush headers immediately so the client learns the stream has started
    // even if the first LLM round trip takes several seconds on a cold model.
    response.flushHeaders?.();

    const abortController = new AbortController();
    request.on("close", () => abortController.abort());

    try {
      for await (const event of this.ai.runTurn({
        tenant,
        messages: parsed.data.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      })) {
        if (abortController.signal.aborted) break;
        writeSseRecord(response, event);
      }
      writeSseRecord(response, { type: "done", iterations: -1 }, "done");
    } catch (error) {
      // The agent loop traps its own errors; anything reaching here is from
      // the socket or SSE write path, where the only honest thing to do is
      // tell the client it is over.
      writeSseRecord(
        response,
        {
          type: "error",
          code: "internal_error",
          message: error instanceof Error ? error.message : String(error),
        },
        "error",
      );
    } finally {
      response.end();
    }
  }
}

function writeSseRecord(response: Response, data: unknown, eventName?: string): void {
  // SSE is line-oriented and carries one event per `data:` + blank-line record.
  // JSON.stringify guarantees no embedded newlines, which is the only thing
  // the SSE grammar actually forbids inside a `data:` field.
  if (eventName) {
    response.write(`event: ${eventName}\n`);
  }
  response.write(`data: ${JSON.stringify(data)}\n\n`);
}
