export type EventStatus = "success" | "failure" | "retry" | "timeout" | "degraded" | "neutral";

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
  processId: string;
  processName: string;
  status: EventStatus;
  severity: EventSeverity;
  durationMs: number;
  correlationId: string;
  actor?: string;
  message: string;
  payload: Record<string, unknown>;
  /** GitHub branch or tag name, when the source recorded one. */
  ref?: string;
  refType?: "branch" | "tag";
  /** Pull-request base branch. */
  baseRef?: string;
  defaultBranch?: string;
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
  refs?: string[];
}

export interface EventBucket {
  /** Bucket start, epoch ms. */
  t: number;
  total: number;
  failures: number;
  degraded: number;
}
