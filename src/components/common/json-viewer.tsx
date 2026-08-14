"use client";

import { useState } from "react";
import { Check, ChevronRight, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * Collapsible, syntax-coloured payload viewer.
 *
 * Raw payloads matter in an observability product — an operator has to be able
 * to see exactly what arrived, not a summary of it — so the viewer preserves the
 * source shape and never reformats values.
 */
export function JsonViewer({
  data,
  className,
  defaultExpanded = true,
  maxHeight = 320,
}: {
  data: unknown;
  className?: string;
  defaultExpanded?: boolean;
  maxHeight?: number;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard can be unavailable (insecure context, denied permission).
      // Failing silently is correct here: the payload is still on screen.
    }
  };

  return (
    <div className={cn("relative rounded-md border border-border bg-surface-inset", className)}>
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={copy}
        className="absolute right-1.5 top-1.5 z-10 text-faint-foreground hover:text-foreground"
        aria-label="Copy JSON payload"
      >
        {copied ? <Check className="text-ok" /> : <Copy />}
      </Button>
      <div className="overflow-auto p-2.5 font-mono text-[0.6875rem] leading-[1.55]" style={{ maxHeight }}>
        <JsonNode value={data as JsonValue} name={null} depth={0} defaultExpanded={defaultExpanded} isLast />
      </div>
    </div>
  );
}

function JsonNode({
  value,
  name,
  depth,
  defaultExpanded,
  isLast,
}: {
  value: JsonValue;
  name: string | null;
  depth: number;
  defaultExpanded: boolean;
  isLast: boolean;
}) {
  // Deep nodes start collapsed so a large payload does not fill the drawer.
  const [expanded, setExpanded] = useState(defaultExpanded && depth < 2);

  const isObject = value !== null && typeof value === "object";
  const isArray = Array.isArray(value);

  if (!isObject) {
    return (
      <div style={{ paddingLeft: depth * 12 }}>
        {name !== null && <span className="text-chart-5">&quot;{name}&quot;</span>}
        {name !== null && <span className="text-faint-foreground">: </span>}
        <JsonLeaf value={value} />
        {!isLast && <span className="text-faint-foreground">,</span>}
      </div>
    );
  }

  const entries = isArray
    ? (value as JsonValue[]).map((item, index) => [String(index), item] as const)
    : Object.entries(value as Record<string, JsonValue>);

  const open = isArray ? "[" : "{";
  const close = isArray ? "]" : "}";

  return (
    <div style={{ paddingLeft: depth * 12 }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="group inline-flex items-center gap-0.5 rounded hover:bg-accent"
        aria-expanded={expanded}
      >
        <ChevronRight
          className={cn(
            "size-2.5 shrink-0 text-faint-foreground transition-transform",
            expanded && "rotate-90",
          )}
        />
        {name !== null && (
          <>
            <span className="text-chart-5">&quot;{name}&quot;</span>
            <span className="text-faint-foreground">:&nbsp;</span>
          </>
        )}
        <span className="text-muted-foreground">{open}</span>
        {!expanded && (
          <>
            <span className="px-1 text-faint-foreground">
              {entries.length} {entries.length === 1 ? "key" : "keys"}
            </span>
            <span className="text-muted-foreground">{close}</span>
          </>
        )}
      </button>

      {expanded && (
        <>
          {entries.map(([key, child], index) => (
            <JsonNode
              key={key}
              name={isArray ? null : key}
              value={child}
              depth={depth + 1}
              defaultExpanded={defaultExpanded}
              isLast={index === entries.length - 1}
            />
          ))}
          <div style={{ paddingLeft: 0 }}>
            <span className="text-muted-foreground">{close}</span>
            {!isLast && <span className="text-faint-foreground">,</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** Only ever receives a primitive — objects and arrays are handled by JsonNode. */
function JsonLeaf({ value }: { value: string | number | boolean | null }) {
  if (value === null) return <span className="text-faint-foreground">null</span>;
  if (typeof value === "boolean") return <span className="text-chart-4">{String(value)}</span>;
  if (typeof value === "number") return <span className="text-chart-3">{value}</span>;
  return <span className="text-chart-2">&quot;{value}&quot;</span>;
}

/** Inline monospace identifier with copy-on-click — used for correlation ids. */
export function CopyableCode({ value, className }: { value: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          // Nothing useful to tell the user; the value remains selectable.
        }
      }}
      title={`Copy ${value}`}
      className={cn(
        "group inline-flex max-w-full items-center gap-1 rounded border border-border bg-surface-inset px-1.5 py-px font-mono text-2xs text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground",
        className,
      )}
    >
      <span className="truncate">{value}</span>
      {copied ? (
        <Check className="size-2.5 shrink-0 text-ok" />
      ) : (
        <Copy className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
      )}
    </button>
  );
}
