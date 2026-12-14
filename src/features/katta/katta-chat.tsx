"use client";

import { useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { consumeSseBuffer, type KattaEvent } from "@/features/katta/katta-stream";

interface ToolTrace {
  name: string;
  summary: string;
}

interface Turn {
  role: "user" | "assistant";
  content: string;
  tools: ToolTrace[];
}

const SUGGESTIONS = [
  "What is going wrong right now?",
  "Which processes look unhealthy?",
  "Summarise the open signals.",
];

export function KattaChat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  async function ask(text: string) {
    const content = text.trim();
    if (!content || pending) return;

    const history = [...turns, { role: "user" as const, content, tools: [] }];
    setTurns([...history, { role: "assistant", content: "", tools: [] }]);
    setDraft("");
    setPending(true);
    setFailure(null);
    setStatus("Katta is reading the process…");

    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: history
            .filter((turn) => turn.content.trim().length > 0)
            .map((turn) => ({ role: turn.role, content: turn.content })),
        }),
      });

      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string; detail?: string };
        } | null;
        throw new Error(body?.error?.detail || body?.error?.message || "Katta is unavailable.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const parsed = consumeSseBuffer(buffer);
        buffer = parsed.rest;
        applyEvents(parsed.events, setTurns, setStatus, setFailure);
        listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Katta is unavailable.");
    } finally {
      setPending(false);
      setStatus(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-border px-4 py-4 md:px-6">
        <p className="eyebrow">Ask</p>
        <h1 className="text-lg font-semibold tracking-tight">Katta</h1>
        <p className="mt-1 max-w-xl text-sm text-muted-foreground">
          Ask what is happening in the process. Katta reads signals, processes and events. She does
          not change anything.
        </p>
      </header>

      <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5 md:px-6">
        {turns.length === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Start with a question about the live process.</p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="rounded-md border border-border px-3 py-1.5 text-left text-sm hover:bg-accent"
                  onClick={() => void ask(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn, index) => (
          <article key={index} className={turn.role === "user" ? "ml-auto max-w-2xl" : "max-w-3xl"}>
            <p className="eyebrow mb-1">{turn.role === "user" ? "You" : "Katta"}</p>
            {turn.tools.length > 0 && (
              <ul className="mb-2 space-y-1">
                {turn.tools.map((tool, toolIndex) => (
                  <li key={toolIndex} className="text-xs text-muted-foreground">
                    {tool.name}
                    {tool.summary ? ` — ${tool.summary}` : ""}
                  </li>
                ))}
              </ul>
            )}
            <p className="whitespace-pre-wrap text-sm leading-relaxed">
              {turn.content || (turn.role === "assistant" && pending ? "" : "")}
            </p>
          </article>
        ))}

        {status && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" />
            {status}
          </p>
        )}
        {failure && (
          <p className="text-sm text-critical" role="alert">
            {failure}
          </p>
        )}
      </div>

      <form
        className="flex gap-2 border-t border-border px-4 py-3 md:px-6"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(draft);
        }}
      >
        <label className="sr-only" htmlFor="katta-question">
          Question for Katta
        </label>
        <input
          id="katta-question"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask Katta about the process"
          disabled={pending}
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm outline-none focus-visible:outline-2 focus-visible:outline-ring"
        />
        <Button type="submit" disabled={pending || draft.trim().length === 0}>
          <Send />
          Ask
        </Button>
      </form>
    </div>
  );
}

function applyEvents(
  events: KattaEvent[],
  setTurns: React.Dispatch<React.SetStateAction<Turn[]>>,
  setStatus: (value: string | null) => void,
  setFailure: (value: string | null) => void,
) {
  for (const event of events) {
    if (event.type === "status") {
      setStatus(event.stage === "thinking" ? "Katta is reading the process…" : "Katta is answering…");
    } else if (event.type === "tool") {
      setTurns((current) => updateAssistant(current, (turn) => ({
        ...turn,
        tools: [...turn.tools, { name: event.name, summary: event.summary }],
      })));
    } else if (event.type === "token") {
      setTurns((current) => updateAssistant(current, (turn) => ({
        ...turn,
        content: turn.content + event.token,
      })));
    } else if (event.type === "error") {
      setFailure(event.message);
    } else if (event.type === "done") {
      setStatus(null);
    }
  }
}

function updateAssistant(turns: Turn[], update: (turn: Turn) => Turn): Turn[] {
  const next = [...turns];
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const turn = next[index];
    if (turn?.role === "assistant") {
      next[index] = update(turn);
      break;
    }
  }
  return next;
}
