/**
 * One SSE record from `POST /ai/chat`.
 *
 * The API writes `data: {json}\n\n`. A record may also carry an `event:` line;
 * the JSON itself has the `type`, which is what the console branches on.
 */
export type KattaEvent =
  | { type: "status"; stage: "thinking" | "answering"; detail?: string }
  | { type: "tool"; name: string; summary: string }
  | { type: "token"; token: string }
  | { type: "done"; iterations: number }
  | { type: "error"; code: string; message: string };

export function consumeSseBuffer(buffer: string): { events: KattaEvent[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: KattaEvent[] = [];

  for (const part of parts) {
    const data = part
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("");
    if (!data || data === "[DONE]") continue;
    try {
      const parsed = JSON.parse(data) as KattaEvent;
      if (parsed && typeof parsed === "object" && "type" in parsed) events.push(parsed);
    } catch {
      // A truncated or non-JSON comment line is not a turn. Drop it.
    }
  }

  return { events, rest };
}
