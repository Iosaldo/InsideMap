import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { ProcessStage } from "../../ports";

export type OverlayHealth = "normal" | "warning" | "critical" | "unknown";

const NODE_WIDTH = 220;
const NODE_HEIGHT = 108;
const COL_REPO = 40;
const COL_REF = 300;
const COL_EVENT = 560;
const ROW = 140;

export interface OverlayNode {
  id: string;
  position: { x: number; y: number };
  width: number;
  height: number;
  type: "processNode";
  data: {
    nodeId: string;
    label: string;
    stage: ProcessStage;
    status: OverlayHealth;
    external: boolean;
    signalCount: number;
    source?: string;
    ref?: string | null;
    refType?: string | null;
    refEvent?: "create" | "delete";
    repository?: string | null;
  };
}

export interface OverlayEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  data: { branchShare: number | null };
}

type GraphNode = OverlayNode;
type GraphEdge = OverlayEdge;

export interface GitHubGraphDecoration {
  branches: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
}

function readString(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function githubEvents(events: readonly CanonicalEvent[]): CanonicalEvent[] {
  return events.filter((event) => event.source === "github");
}

export function githubBranchesFromEvents(events: readonly CanonicalEvent[]): string[] {
  const refs = new Set<string>();
  for (const event of githubEvents(events)) {
    const ref = readString(event.metadata, "ref");
    if (ref) refs.add(ref);
  }
  return [...refs].sort((a, b) => a.localeCompare(b));
}

function statusFrom(events: readonly CanonicalEvent[]): OverlayHealth {
  if (events.some((event) => event.outcome === "failure" || event.outcome === "timeout")) {
    return "critical";
  }
  if (events.some((event) => event.outcome === "degraded" || event.outcome === "retry")) {
    return "warning";
  }
  if (events.some((event) => event.outcome === "success")) return "normal";
  return "unknown";
}

function isCreate(event: CanonicalEvent): boolean {
  return event.eventType === "create" || event.eventType.startsWith("create.");
}

function isDelete(event: CanonicalEvent): boolean {
  return event.eventType === "delete" || event.eventType.startsWith("delete.");
}

function isCi(event: CanonicalEvent): boolean {
  return (
    event.eventType.startsWith("workflow_run") ||
    event.eventType.startsWith("check_run") ||
    event.eventType.startsWith("deployment_status")
  );
}

function node(params: {
  id: string;
  x: number;
  y: number;
  label: string;
  stage: GraphNode["data"]["stage"];
  status: OverlayHealth;
  external?: boolean;
  ref?: string;
  refType?: string;
  refEvent?: "create" | "delete";
  repository?: string;
}): GraphNode {
  return {
    id: params.id,
    position: { x: params.x, y: params.y },
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
    type: "processNode",
    data: {
      nodeId: params.id,
      label: params.label,
      stage: params.stage,
      status: params.status,
      external: params.external === true,
      signalCount: 0,
      source: "github",
      ref: params.ref,
      refType: params.refType,
      refEvent: params.refEvent,
      repository: params.repository,
    },
  };
}

function edge(source: string, target: string, label?: string): GraphEdge {
  return {
    id: `e-${source}-${target}`,
    source,
    target,
    ...(label ? { label } : {}),
    data: { branchShare: null },
  };
}

/**
 * A process map for a GitHub CI process, derived from observed events.
 *
 * Provisioned GitHub processes have no authored topology — connecting a
 * repository creates the process row, not the boxes. Without this overlay the
 * map is an empty pane for the one process the operator just connected.
 */
export function synthesizeGitHubGraph(events: readonly CanonicalEvent[]): GitHubGraphDecoration {
  const deliveries = githubEvents(events);
  const branches = githubBranchesFromEvents(deliveries);
  const repository =
    deliveries.map((event) => readString(event.metadata, "repository")).find(Boolean) ?? "GitHub";

  const byRef = new Map<string, CanonicalEvent[]>();
  const unscoped: CanonicalEvent[] = [];
  for (const event of deliveries) {
    const ref = readString(event.metadata, "ref");
    if (!ref) {
      unscoped.push(event);
      continue;
    }
    const bucket = byRef.get(ref) ?? [];
    bucket.push(event);
    byRef.set(ref, bucket);
  }

  const rows = branches.length > 0 ? branches : ["(no branch)"];
  const repoId = "github-repo";
  const nodes: GraphNode[] = [
    node({
      id: repoId,
      x: COL_REPO,
      y: Math.max(40, ((rows.length - 1) * ROW) / 2),
      label: repository,
      stage: "ingest",
      status: statusFrom(deliveries),
      external: true,
      repository,
    }),
  ];
  const edges: GraphEdge[] = [];

  rows.forEach((ref, index) => {
    const y = 40 + index * ROW;
    const related = byRef.get(ref) ?? unscoped;
    const refType = related.map((event) => readString(event.metadata, "refType")).find(Boolean) ?? "branch";
    const refId = `github-ref:${ref}`;
    nodes.push(
      node({
        id: refId,
        x: COL_REF,
        y,
        label: ref,
        stage: "execute",
        status: statusFrom(related.filter((event) => !isCreate(event) && !isDelete(event))),
        ref,
        refType,
        repository,
      }),
    );
    edges.push(edge(repoId, refId));

    const created = related.filter(isCreate);
    const deleted = related.filter(isDelete);
    const ci = related.filter(isCi);
    let eventX = COL_EVENT;

    if (created.length > 0) {
      const id = `github-create:${ref}`;
      nodes.push(
        node({
          id,
          x: eventX,
          y,
          label: "Branch created",
          stage: "ingest",
          status: "unknown",
          ref,
          refType,
          refEvent: "create",
          repository,
        }),
      );
      edges.push(edge(refId, id, "create"));
      eventX += 260;
    }

    if (ci.length > 0) {
      const id = `github-ci:${ref}`;
      nodes.push(
        node({
          id,
          x: eventX,
          y,
          label: "CI",
          stage: "execute",
          status: statusFrom(ci),
          ref,
          refType,
          repository,
        }),
      );
      edges.push(edge(refId, id, "ci"));
      eventX += 260;
    }

    if (deleted.length > 0) {
      const id = `github-delete:${ref}`;
      nodes.push(
        node({
          id,
          x: eventX,
          y,
          label: "Branch deleted",
          stage: "complete",
          status: "unknown",
          ref,
          refType,
          refEvent: "delete",
          repository,
        }),
      );
      edges.push(edge(refId, id, "delete"));
    }
  });

  return { branches, nodes, edges };
}

/**
 * Attaches GitHub branch metadata to an authored map, and appends create/delete
 * nodes when those events have been observed.
 */
export function decorateAuthoredGraph(
  authored: { nodes: GraphNode[]; edges: GraphEdge[] },
  events: readonly CanonicalEvent[],
): GitHubGraphDecoration {
  const deliveries = githubEvents(events);
  const branches = githubBranchesFromEvents(deliveries);
  const latest = [...deliveries].sort((a, b) => b.timestamp - a.timestamp)[0];
  const latestRef = latest ? readString(latest.metadata, "ref") : null;
  const latestRefType = latest ? readString(latest.metadata, "refType") : null;
  const repository = latest ? readString(latest.metadata, "repository") : null;

  const nodes: GraphNode[] = authored.nodes.map((item) => ({
    ...item,
    data: {
      ...item.data,
      source: item.data.source ?? (deliveries.length > 0 ? "github" : undefined),
      ref: typeof item.data.ref === "string" ? item.data.ref : latestRef,
      refType: typeof item.data.refType === "string" ? item.data.refType : latestRefType,
      repository: typeof item.data.repository === "string" ? item.data.repository : repository,
    },
  }));

  const edges = [...authored.edges];
  const maxX = nodes.reduce((max, item) => Math.max(max, item.position.x), 0);
  const maxY = nodes.reduce((max, item) => Math.max(max, item.position.y), 0);
  const anchor = nodes[nodes.length - 1]?.id;

  const seen = new Set<string>();
  let extra = 0;
  for (const event of deliveries) {
    const ref = readString(event.metadata, "ref");
    if (!ref) continue;
    const kind: "create" | "delete" | null = isCreate(event)
      ? "create"
      : isDelete(event)
        ? "delete"
        : null;
    if (!kind) continue;
    const id = `github-${kind}:${ref}`;
    if (seen.has(id)) continue;
    seen.add(id);
    nodes.push(
      node({
        id,
        x: maxX + 280,
        y: maxY + extra * ROW,
        label: kind === "create" ? "Branch created" : "Branch deleted",
        stage: kind === "create" ? "ingest" : "complete",
        status: "unknown",
        ref,
        refType: readString(event.metadata, "refType") ?? "branch",
        refEvent: kind,
        repository: readString(event.metadata, "repository") ?? repository ?? undefined,
      }),
    );
    if (anchor) edges.push(edge(anchor, id, kind));
    extra += 1;
  }

  return { branches, nodes, edges };
}
