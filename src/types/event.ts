export type EventStatus = "success" | "failure" | "retry" | "timeout" | "degraded";

export type EventSeverity = "info" | "notice" | "warning" | "error";

export type EventSource =
  | "Stripe"
  | "PostgreSQL"
  | "GitHub"
  | "Slack"
  | "Jira"
  | "Notion"
  | "Google Workspace"
  | "Microsoft Teams"
  | "Internal API"
  | "Kafka";

export interface OperationalEvent {
  id: string;
  /** Epoch milliseconds with sub-second precision preserved for display. */
  timestamp: number;
  type: string;
  source: EventSource;
  /** Null until correlation resolves a process for this event. */
  processId: string | null;
  processName: string;
  status: EventStatus;
  severity: EventSeverity;
  /** Null when the source reported no duration — not the same as instantaneous. */
  durationMs: number | null;
  /** Null when the event belongs to no wider unit of work. */
  correlationId: string | null;
  actor?: string;
  message: string;
  payload: Record<string, unknown>;
  /** Ids of events sharing the correlation id, ordered by time. */
  relatedEventIds: string[];
  signalIds: string[];
  dependencies: string[];
}

export interface EventFilters {
  search?: string;
  sources?: EventSource[];
  processIds?: string[];
  types?: string[];
  statuses?: EventStatus[];
  severities?: EventSeverity[];
}

export interface EventBucket {
  /** Bucket start, epoch ms. */
  t: number;
  total: number;
  failures: number;
  degraded: number;
}
