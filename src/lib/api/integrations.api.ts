import type { Integration, IntegrationCategory } from "@/types/organization";
import { http, queryString } from "./client";

export interface IntegrationQuery {
  search?: string;
  categories?: IntegrationCategory[];
}

export function listIntegrations(query: IntegrationQuery = {}): Promise<Integration[]> {
  return http<Integration[]>(`/integrations${queryString(query as Record<string, unknown>)}`);
}

export function getIntegration(id: string): Promise<Integration> {
  return http<Integration>(`/integrations/${encodeURIComponent(id)}`);
}

/**
 * What connecting this vendor involves, when it is an authorization.
 *
 * Present means the operator is sent to the provider to sign in and grant
 * access, and InsideMap registers the webhook itself. Absent means the older
 * shape: we mint an endpoint and a signing secret for somebody to wire up by
 * hand at the provider.
 */
export interface CatalogueOAuth {
  scopes: string;
  /** What gets picked afterwards, in the operator's words: "repository". */
  resourceLabel: string;
  /** What the scopes actually grant, to be said before they leave. */
  grantSummary: string;
}

/** Operator guide from the catalogue. Rendered as-is — do not rewrite in the console. */
export interface CatalogueDocs {
  setup: string[];
  events: string;
  stores: string;
  limits?: string;
}

/** One connector the platform can receive from. */
export interface CatalogueEntry {
  vendor: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  /**
   * How this vendor is connected. The wizard branches on this.
   */
  authMode: "oauth" | "github_app" | "api_key" | "connection" | "webhook_handover";
  docs: CatalogueDocs;
  /**
   * Whether to stop offering this connector.
   *
   * Not the same as "has one": a vendor authorized per resource can be connected
   * many times, so it stays offerable. See `connectedCount` for the count.
   */
  connected: boolean;
  integrationId: string | null;
  oauth?: CatalogueOAuth;
  /**
   * Whether the ingestion pipeline can normalize this vendor's payloads.
   *
   * Derived on the server from the registered adapters. False means connecting
   * would create a source that never receives anything, so the console must not
   * offer it.
   */
  available: boolean;
  /** Why not, in plain words. Null when available. */
  unavailableReason: string | null;
  /** How many integrations this organization already has for the vendor. */
  connectedCount: number;
}

export function getCatalogue(): Promise<CatalogueEntry[]> {
  return http<CatalogueEntry[]>("/integrations/catalogue");
}

/**
 * What connecting a source hands back.
 *
 * `signingSecret` arrives here and nowhere else — no read path carries it and
 * there is no endpoint that reveals it later, so whatever shows it must show it
 * now or the operator has to rotate the credential.
 */
export interface CreatedIntegration {
  integration: Integration;
  webhookUrl: string | null;
  signingSecret: string | null;
}

export interface PostgresConnectionInput {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl: "require" | "disable";
}

export interface PostgresTableMapping {
  occurredAtColumn: string;
  entityIdColumn: string;
  eventTypeMode: "static" | "column";
  eventTypeValue: string;
  watermarkColumn: string;
  watermarkType: "timestamp" | "number" | "text";
  payloadColumns: string[];
  outcomeColumn?: string | null;
}

export function createIntegration(input: {
  vendor: string;
  name?: string;
  externalId?: string;
  connection?: PostgresConnectionInput;
}): Promise<CreatedIntegration> {
  return http<CreatedIntegration>("/integrations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface ConnectionProbe {
  ok: boolean;
  accountLabel: string | null;
  detail: string;
}

export function probeIntegrationConnection(input: {
  vendor: string;
  connection: PostgresConnectionInput;
}): Promise<ConnectionProbe> {
  return http<ConnectionProbe>("/integrations/connection/probe", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateIntegrationConnection(
  id: string,
  connection: PostgresConnectionInput,
): Promise<Integration> {
  return http<Integration>(`/integrations/${encodeURIComponent(id)}/connection`, {
    method: "POST",
    body: JSON.stringify({ connection }),
  });
}

export function mapIntegrationResources(
  id: string,
  resources: Array<{ resource: string; mapping: PostgresTableMapping }>,
): Promise<Integration> {
  return http<Integration>(`/integrations/${encodeURIComponent(id)}/resources`, {
    method: "POST",
    body: JSON.stringify({ resources }),
  });
}

/**
 * Moves an integration between lifecycle states.
 *
 * One function for both directions because the server treats them as one
 * transition: reconnecting is connecting something that was disconnected.
 */
export function setIntegrationState(
  id: string,
  action: "connect" | "disconnect",
): Promise<Integration> {
  return http<Integration>(`/integrations/${encodeURIComponent(id)}/${action}`, {
    method: "POST",
  });
}

/**
 * Edits the display name and the non-secret provider settings.
 *
 * `settings` is replaced wholesale, not merged — send the complete map, or a
 * removed key comes back.
 */
export function updateIntegration(
  id: string,
  patch: { name?: string; settings?: Record<string, unknown> },
): Promise<Integration> {
  return http<Integration>(`/integrations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

/**
 * Removes an integration for good.
 *
 * Harder to reverse than disconnecting: the row goes, its credential is revoked,
 * and the signing secret cannot be recovered — reconnecting is a fresh setup.
 * Ingested events and the audit trail are unaffected.
 */
export function deleteIntegration(id: string): Promise<void> {
  return http<void>(`/integrations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Where to send the browser to authorize a connector, and what it grants. */
export interface AuthorizationStart {
  url: string;
  grantSummary: string;
}

/**
 * Begins an authorization.
 *
 * Authenticated, unlike the redirect that follows: the callback arrives back
 * from the provider with no session of its own, so who is connecting is sealed
 * into the `state` this call mints. Nothing is created until the operator
 * actually authorizes.
 */
export function beginIntegrationOAuth(vendor: string): Promise<AuthorizationStart> {
  return http<AuthorizationStart>(
    `/integrations/oauth/${encodeURIComponent(vendor)}/authorize`,
    { method: "POST" },
  );
}

/** Something an authorized integration can be pointed at — a repository. */
export interface ConnectorResource {
  id: string;
  label: string;
  description: string;
  private: boolean;
  type?: string;
  columns?: Array<{ name: string; dataType: string }>;
  selected?: boolean;
  mapping?: PostgresTableMapping;
}

export function listIntegrationResources(id: string): Promise<ConnectorResource[]> {
  return http<ConnectorResource[]>(`/integrations/${encodeURIComponent(id)}/resources`);
}

/** Points the integration at a resource, which is what registers the webhook. */
export function selectIntegrationResource(id: string, resource: string): Promise<Integration> {
  return http<Integration>(`/integrations/${encodeURIComponent(id)}/resource`, {
    method: "POST",
    body: JSON.stringify({ resource }),
  });
}

export interface ConnectivityReport {
  integrationId: string;
  state: Integration["state"];
  health: Integration["health"];
  findings: string[];
  lastEventAt: number | null;
  checkedAt: number;
}

export function testIntegration(id: string): Promise<ConnectivityReport> {
  return http<ConnectivityReport>(`/integrations/${encodeURIComponent(id)}/test`, {
    method: "POST",
  });
}

export interface EnqueuedSync {
  id: string;
  kind: string;
  status: string;
}

export function syncIntegration(id: string): Promise<EnqueuedSync> {
  return http<EnqueuedSync>(`/integrations/${encodeURIComponent(id)}/sync`, { method: "POST" });
}

/** Categories that exist in the catalogue, even when nothing is connected in them. */
export const INTEGRATION_CATEGORIES: Array<{ key: IntegrationCategory; label: string }> = [
  { key: "development", label: "Development" },
  { key: "communication", label: "Communication" },
  { key: "payments", label: "Payments" },
  { key: "databases", label: "Databases" },
  { key: "cloud", label: "Cloud" },
  { key: "productivity", label: "Productivity" },
];
