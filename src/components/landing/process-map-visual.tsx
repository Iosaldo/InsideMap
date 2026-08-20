"use client";

import { cn } from "@/lib/utils";

/**
 * The living process map, reduced to the neighbourhood that carries the
 * product's actual story.
 *
 * These are the real processes modelled in the workspace and the real shared
 * dependency between them: Invoice Generation, Payment Processing and Refund
 * Handling all write to the same PostgreSQL ledger relation, and Order
 * Fulfillment and Vendor Settlement sit downstream. That is why one batch job
 * degrades payments — the map *is* the explanation, which is why it earns the
 * centre of the hero rather than a chart.
 *
 * Nodes are real DOM (so the type is crisp and the styling is the console's);
 * only the connectors are SVG, drawn in a normalised 0–100 space with
 * non-scaling strokes so they stay hairlines at any container size.
 *
 * Two layouts, not one scaled down. A phone gets the same six nodes and the
 * same five edges rearranged into a vertical flow — squashing the wide layout
 * would push the outer chips past the container edge and clip their labels,
 * which is precisely the "stacked desktop dashboard" the design brief rules
 * out. Both render; CSS picks one, so there is no hydration guess.
 */

type NodeStatus = "normal" | "warn" | "critical";

interface MapNode {
  id: string;
  label: string;
  sublabel?: string;
  /** Status once the risk has propagated (phase >= detectAt). */
  status: NodeStatus;
}

const NODES: MapNode[] = [
  { id: "invoice", label: "Invoice Generation", status: "warn" },
  { id: "payment", label: "Payment Processing", status: "critical" },
  { id: "refund", label: "Refund Handling", status: "warn" },
  { id: "ledger", label: "PostgreSQL", sublabel: "ledger", status: "critical" },
  { id: "fulfillment", label: "Order Fulfillment", status: "normal" },
  { id: "settlement", label: "Vendor Settlement", status: "normal" },
];

const EDGES: Array<{ from: string; to: string; hot: boolean }> = [
  { from: "invoice", to: "ledger", hot: true },
  { from: "payment", to: "ledger", hot: true },
  { from: "refund", to: "ledger", hot: true },
  { from: "ledger", to: "fulfillment", hot: false },
  { from: "ledger", to: "settlement", hot: false },
];

type Coords = Record<string, { x: number; y: number }>;

/** Three writers on the left converge on the shared relation, two consumers on the right. */
const WIDE: Coords = {
  invoice: { x: 15, y: 15 },
  payment: { x: 15, y: 50 },
  refund: { x: 15, y: 85 },
  ledger: { x: 50, y: 50 },
  fulfillment: { x: 85, y: 28 },
  settlement: { x: 85, y: 72 },
};

/** The same graph folded into a vertical flow for narrow viewports. */
const NARROW: Coords = {
  invoice: { x: 30, y: 10 },
  payment: { x: 30, y: 30 },
  refund: { x: 30, y: 50 },
  ledger: { x: 62, y: 70 },
  fulfillment: { x: 26, y: 90 },
  settlement: { x: 74, y: 90 },
};

const BY_ID = new Map(NODES.map((n) => [n.id, n]));

export function ProcessMapVisual({
  phase,
  detectAt,
  className,
  compact = false,
}: {
  phase: number;
  detectAt: number;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "bg-grid relative w-full overflow-hidden rounded-lg border border-border",
        // `min-h`, not `h`: the hero stretches this to fill its grid column with
        // `flex-1`, and a definite height would either fight that or — against a
        // zero flex-basis — collapse the map to nothing in a stacked layout.
        compact ? "h-52" : "min-h-56 sm:min-h-64",
        className,
      )}
    >
      <Graph coords={NARROW} phase={phase} detectAt={detectAt} className="sm:hidden" />
      <Graph coords={WIDE} phase={phase} detectAt={detectAt} className="hidden sm:block" />
    </div>
  );
}

function Graph({
  coords,
  phase,
  detectAt,
  className,
}: {
  coords: Coords;
  phase: number;
  detectAt: number;
  className?: string;
}) {
  const mapped = phase >= 1;
  const detected = phase >= detectAt;

  return (
    <div className={cn("absolute inset-0", className)} aria-hidden>
      <svg className="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {EDGES.map((edge, i) => {
          const from = coords[edge.from];
          const to = coords[edge.to];
          const live = detected && edge.hot;
          return (
            <line
              key={`${edge.from}-${edge.to}`}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              vectorEffect="non-scaling-stroke"
              strokeWidth={live ? 1.5 : 1}
              className={cn(
                "transition-[stroke,stroke-width,opacity] duration-700 ease-out",
                mapped ? "opacity-100" : "opacity-0",
                live ? "stroke-critical/70" : "stroke-border-strong",
              )}
              style={{ transitionDelay: mapped ? `${i * 90}ms` : "0ms" }}
            />
          );
        })}
      </svg>

      {NODES.map((node, i) => {
        const status: NodeStatus = detected ? node.status : "normal";
        return (
          <div
            key={node.id}
            className={cn(
              "absolute -translate-x-1/2 -translate-y-1/2 transition-[opacity,transform] duration-700 ease-out",
              mapped ? "scale-100 opacity-100" : "scale-95 opacity-0",
            )}
            style={{
              left: `${coords[node.id].x}%`,
              top: `${coords[node.id].y}%`,
              transitionDelay: mapped ? `${i * 70}ms` : "0ms",
            }}
          >
            <MapNodeChip node={node} status={status} pulse={detected && status === "critical"} />
          </div>
        );
      })}
    </div>
  );
}

const RAIL: Record<NodeStatus, string> = {
  normal: "bg-ok",
  warn: "bg-warn",
  critical: "bg-critical",
};

const RING: Record<NodeStatus, string> = {
  normal: "border-border",
  warn: "border-warn-border",
  critical: "border-critical-border",
};

function MapNodeChip({
  node,
  status,
  pulse,
}: {
  node: MapNode;
  status: NodeStatus;
  pulse: boolean;
}) {
  return (
    <div className="relative">
      {pulse && (
        <span className="absolute -inset-1 rounded-lg border border-critical/40 motion-safe:animate-pulse-ring" />
      )}
      <div
        className={cn(
          "relative flex items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-md border bg-surface-raised py-1.5 pl-2.5 pr-2.5 shadow-panel transition-colors duration-700",
          RING[status],
        )}
      >
        <span
          className={cn(
            "absolute inset-y-0 left-0 w-[2px] transition-colors duration-700",
            RAIL[status],
          )}
        />
        <span className="text-[0.625rem] font-medium leading-none text-foreground sm:text-[0.6875rem]">
          {node.label}
        </span>
        {node.sublabel && (
          <span className="font-mono text-[0.5625rem] leading-none text-faint-foreground sm:text-[0.625rem]">
            · {node.sublabel}
          </span>
        )}
      </div>
    </div>
  );
}
