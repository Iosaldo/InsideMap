import type { IntegrationCategory } from "../../ports";
import type { ConnectorAuthMode } from "./connectors/connector";

/**
 * The connector catalogue.
 *
 * A static list rather than a table: these entries describe what the platform
 * knows how to receive, which is a property of the code that normalizes each
 * provider's payload, not of any one organization's data. Adding a row to a
 * table would not teach the platform a new format, so a table would be a
 * promise the ingestion pipeline cannot keep.
 *
 * `vendor` is the join key to everything else. Events carry a `source` that
 * adapters stamp with the vendor name, and `IntegrationsService` groups observed
 * deliveries by it — so a vendor string that does not match what the adapter
 * stamps produces an integration that looks permanently silent.
 *
 * The landing page repeats this list in `components/landing/enterprise-systems.tsx`
 * and its comment promises to mirror the catalogue. Change one, change the other:
 * a buyer who finds an integration advertised there and absent here has been
 * told something untrue.
 *
 * `docs` is the operator guide the console renders. It must match the adapter
 * and the connect wizard, not the landing copy.
 */

/**
 * What connecting this vendor involves, when it is an authorization rather than
 * a handover.
 *
 * Its presence is the whole switch: an entry with `oauth` sends the operator to
 * the provider to sign in and grant access, and InsideMap registers the webhook
 * itself. An entry without it keeps the older shape — we mint an endpoint and a
 * signing secret, and somebody wires it up at the provider by hand.
 */
export interface CatalogueOAuth {
  /** Sent verbatim to the provider's consent screen. */
  scopes: string;
  /** What gets picked afterwards, in the operator's words: "repository", "workspace". */
  resourceLabel: string;
  /**
   * What that scope actually grants, said plainly.
   *
   * Shown before the operator leaves for the provider, because a consent screen
   * is a bad place to read the fine print for the first time.
   */
  grantSummary: string;
}

/** Operator-facing how-to. Rendered as-is in the console; keep it short. */
export interface CatalogueDocs {
  /** Steps in the order the wizard actually runs. */
  setup: string[];
  /** What arrives as operational events once connected. */
  events: string;
  /** What is kept, and what is dropped. */
  stores: string;
  /** Scopes, polling, handover limits. Omit rather than pad. */
  limits?: string;
}

export interface CatalogueEntry {
  vendor: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  /**
   * How connecting this vendor works. The console wizard branches on this
   * rather than inferring from the presence of `oauth`.
   */
  authMode: ConnectorAuthMode;
  oauth?: CatalogueOAuth;
  docs: CatalogueDocs;
}

/** Vendors authorized per resource can be connected more than once. */
export function allowsMultipleConnections(entry: CatalogueEntry): boolean {
  return entry.authMode === "oauth" || entry.authMode === "github_app";
}

export const CATALOGUE: readonly CatalogueEntry[] = [
  {
    vendor: "stripe",
    name: "Stripe",
    category: "payments",
    description: "Payment intents, charges and payout events as they settle.",
    authMode: "webhook_handover",
    docs: {
      setup: [
        "Connect here. InsideMap mints a webhook URL and a signing secret — the secret is shown once.",
        "In Stripe, add an endpoint with that URL and paste the signing secret.",
        "Subscribe the endpoint to payment intent, charge and payout events.",
      ],
      events:
        "Stripe deliveries (`evt_…`) for payment intents, charges and payouts as they settle. The object on `data.object` is the entity; the last segment of `type` is the outcome.",
      stores:
        "Ids, amounts, status and failure messages. Customer email and address are treated as sensitive and dropped unless an organisation setting later opts them in.",
      limits:
        "Deliveries authenticate with HMAC-SHA256 on this integration's secret. Losing the secret means rotating it — it cannot be read back. One Stripe connection per workspace.",
    },
  },
  {
    vendor: "postgres",
    name: "PostgreSQL",
    category: "databases",
    description:
      "Poll tables in a database you already run. Map columns to events without exposing a public API.",
    authMode: "connection",
    docs: {
      setup: [
        "Enter host, database, user and password. InsideMap probes the connection before storing anything.",
        "Pick tables and map columns: when it happened, which entity, event type, and a watermark so polls are incremental.",
        "InsideMap polls for new rows. It does not install triggers or open a replication slot.",
      ],
      events:
        "Each new row on a mapped table becomes an operational event. Identity is table plus entity plus watermark, so the same row is not ingested twice.",
      stores:
        "Only the columns you map. The database password is encrypted at rest and is never returned on a read.",
      limits:
        "Production refuses private RFC1918 hosts unless POSTGRES_CONNECTOR_ALLOW_PRIVATE is set on the worker. SSL is required in production. Metadata addresses are always refused.",
    },
  },
  {
    vendor: "github",
    name: "GitHub",
    category: "development",
    description: "Pull requests, deployments and workflow runs.",
    authMode: "oauth",
    oauth: {
      // Broad, and unavoidably so: GitHub has no scope that lists private
      // repositories without also granting read/write to their contents, and
      // `admin:repo_hook` is the only way to create the webhook for you.
      scopes: "repo,admin:repo_hook",
      resourceLabel: "repository",
      grantSummary:
        "GitHub has no narrower OAuth scope that can list private repositories and register a " +
        "webhook, so this grant is `repo` plus `admin:repo_hook`. That is read and write access " +
        "to every repository the authorizing account can reach — contents, issues, pull requests, " +
        "actions, and settings — and permission to create, edit, and delete webhooks on them. " +
        "InsideMap only ever reads event deliveries and registers the one webhook it needs; it " +
        "does not push code, open issues, or change repository settings. Anyone who obtains the " +
        "stored token has the full grant until it is revoked at GitHub.",
    },
    docs: {
      setup: [
        "Continue to GitHub and grant access. The consent screen asks for `repo` and `admin:repo_hook` because GitHub has no narrower pair that can list private repositories and register a webhook.",
        "Pick a repository. You can connect another repository later as a separate source.",
        "InsideMap registers the webhook on that repository. Events arrive as GitHub delivers them.",
      ],
      events:
        "Pull requests, pushes, deployments, workflow runs, check runs, and branch or tag create/delete. Identity is the `X-GitHub-Delivery` header, so a redelivery is the same event. The branch or tag is stored as its own field (`metadata.ref`).",
      stores:
        "Delivery id, event name, action, conclusions, repository identity, and the branch or tag (`metadata.ref`, prefixes stripped). Payload fields marked sensitive are redacted. InsideMap does not push code or change repository settings.",
      limits:
        "The stored token has the full grant until you revoke it at GitHub. Disconnecting stops deliveries immediately; the secret stays valid so reconnecting needs no change at GitHub. Reconnect PATCHes the existing webhook's event list so older connections start receiving branch create/delete without a second hook.",
    },
  },
  {
    vendor: "slack",
    name: "Slack",
    category: "communication",
    description: "Channel activity and workflow steps that mark handoffs between teams.",
    authMode: "oauth",
    oauth: {
      scopes: "channels:read,channels:history,channels:join,groups:read,groups:history",
      resourceLabel: "channel",
      grantSummary:
        "A Slack App bot is installed on the workspace and joins the channels you pick. " +
        "InsideMap reads channel activity as operational events. Message text is treated as " +
        "sensitive and is not stored.",
    },
    docs: {
      setup: [
        "Continue to Slack and install the app on the workspace.",
        "Pick a channel. You can connect another channel later as a separate source.",
        "InsideMap joins that channel. Slack posts Events API payloads to one Request URL for the app (`POST /webhooks/slack`), signed with the app Signing Secret.",
      ],
      events:
        "Channel activity and workflow steps that mark handoffs. URL-verification handshakes are answered at the transport and never stored as events.",
      stores:
        "Channel, timestamps and event type. Message text is treated as sensitive and is not stored.",
      limits:
        "Needs SLACK_CONNECTOR_CLIENT_ID, SLACK_CONNECTOR_CLIENT_SECRET and SLACK_SIGNING_SECRET on this deployment. Slack bot OAuth needs a web Redirect URL; leave PKCE off on the Slack app (localhost plus PKCE is treated as a desktop client and bot scopes are refused). Private channels need the bot invited. Disconnecting leaves the Slack app installed until you remove it in Slack.",
    },
  },
  {
    vendor: "microsoft-teams",
    name: "Microsoft Teams",
    category: "communication",
    description: "Message and meeting events from the workspaces you connect.",
    authMode: "oauth",
    oauth: {
      scopes: "Channel.ReadBasic.All,ChannelMessage.Read.All",
      resourceLabel: "channel",
      grantSummary:
        "Microsoft Graph authorization lists teams and channels this tenant can watch. " +
        "Message text is treated as sensitive and is not stored unless a later setting opts in.",
    },
    docs: {
      setup: [
        "Production is waiting on TEAMS_CONNECTOR_CLIENT_ID and TEAMS_CONNECTOR_CLIENT_SECRET. Both halves are required; one without the other stays off.",
        "Connect stays unavailable until InsideMap can read Teams events. Setting those variables does not start authorization.",
      ],
      events: "Message and meeting events from the teams and channels you connect.",
      stores:
        "Channel identity and event type. Message text is treated as sensitive and will not be stored unless a later setting opts in.",
      limits:
        "Waiting on TEAMS_CONNECTOR_CLIENT_ID and TEAMS_CONNECTOR_CLIENT_SECRET. No adapter is registered, so Connect stays unavailable.",
    },
  },
  {
    vendor: "jira",
    name: "Jira",
    category: "productivity",
    description: "Issue transitions, which is where most process delay becomes visible.",
    authMode: "webhook_handover",
    docs: {
      setup: [
        "Jira has no platform client id. Connect will mint a webhook URL and a signing secret when an adapter can read issue transitions.",
        "Connect stays unavailable until that adapter exists. There is nothing to set in the environment for this connector.",
      ],
      events: "Issue transitions — created, updated, and status changes where process delay shows up.",
      stores: "Issue id, project, status and timestamps. Description bodies are not required for detection.",
      limits:
        "No platform credential. No adapter is registered, so Connect stays unavailable.",
    },
  },
  {
    vendor: "notion",
    name: "Notion",
    category: "productivity",
    description: "Page and database updates for processes that run on documents.",
    authMode: "oauth",
    docs: {
      setup: [
        "Production is waiting on NOTION_CONNECTOR_CLIENT_ID and NOTION_CONNECTOR_CLIENT_SECRET. Both halves are required; one without the other stays off.",
        "Connect stays unavailable until InsideMap can read Notion events. Setting those variables does not start authorization.",
      ],
      events: "Page and database updates for processes that run on documents.",
      stores: "Page or database identity, event type and timestamps — not page body content.",
      limits:
        "Waiting on NOTION_CONNECTOR_CLIENT_ID and NOTION_CONNECTOR_CLIENT_SECRET. No adapter is registered, so Connect stays unavailable.",
    },
  },
  {
    vendor: "google-workspace",
    name: "Google Workspace",
    category: "productivity",
    description: "Drive and Calendar activity.",
    authMode: "oauth",
    docs: {
      setup: [
        "Production is waiting on GOOGLE_WORKSPACE_CONNECTOR_CLIENT_ID and GOOGLE_WORKSPACE_CONNECTOR_CLIENT_SECRET. Both halves are required. Do not reuse the Google sign-in client.",
        "Connect stays unavailable until InsideMap can read Drive and Calendar events. Setting those variables does not start authorization.",
      ],
      events: "Drive and Calendar activity that marks work moving through a process.",
      stores: "Resource identity, event type and timestamps — not file contents or event descriptions.",
      limits:
        "Waiting on GOOGLE_WORKSPACE_CONNECTOR_CLIENT_ID and GOOGLE_WORKSPACE_CONNECTOR_CLIENT_SECRET. No adapter is registered, so Connect stays unavailable.",
    },
  },
  {
    vendor: "otel",
    name: "OpenTelemetry",
    category: "cloud",
    description: "Traces from an OpenTelemetry Collector: latency and errors per service.",
    authMode: "api_key",
    docs: {
      setup: [
        "Connect here. InsideMap mints an API key and shows the traces endpoint — the key is shown once.",
        "In your collector, add an `otlphttp` exporter with `traces_endpoint` set to that URL, `encoding: json` and the header `X-API-Key`.",
        "Add a `batch` processor with `send_batch_max_size: 500` to the traces pipeline.",
      ],
      events:
        "Root spans, error spans, and LLM calls (`gen_ai.*`). Each `service.name` becomes a process; successful child spans that are not LLM calls are dropped.",
      stores:
        "Span ids, name, timing, status and a short list of operational attributes. URLs, SQL, prompts and completions are not stored.",
      limits:
        "Traces only, as OTLP/HTTP JSON — no logs, metrics or protobuf. 1 MB and 500 stored spans per export. One OpenTelemetry connection per workspace.",
    },
  },
  {
    vendor: "openllmetry",
    name: "OpenLLMetry",
    category: "cloud",
    description:
      "LLM traces from the Traceloop / OpenLLMetry SDK: model, latency, tokens and errors per call.",
    authMode: "api_key",
    docs: {
      setup: [
        "Connect here. InsideMap mints an API key and shows the traces endpoint — the key is shown once.",
        "Point the Traceloop SDK at that endpoint. The SDK appends `/v1/traces`, so `baseUrl` / `api_endpoint` is the URL without the trailing `/v1/traces`. Send the key as `X-API-Key`.",
        "JavaScript: `Traceloop.initialize({ baseUrl, headers: { 'X-API-Key': key } })`. Python: `Traceloop.init(api_endpoint=..., headers={'X-API-Key': key})`. Set `TRACELOOP_TRACE_CONTENT=false` so prompts never leave the app.",
      ],
      events:
        "Each LLM call (`gen_ai.*` or `traceloop.span.kind=llm`) as `llm.chat`, `llm.completion`, `llm.embedding` or `llm.tool`. Workflow roots and error spans are kept too. Identity is `traceId:spanId`; the trace id is the correlation.",
      stores:
        "Model, provider, operation, token counts, finish reason, workflow and task names, latency and status. Prompts, completions, messages and `traceloop.entity.input` / `output` are dropped. Set `TRACELOOP_TRACE_CONTENT=false` anyway so that content is not exported.",
      limits:
        "Same door as OpenTelemetry: OTLP/HTTP JSON on `/otlp/v1/traces`, 1 MB and 500 stored spans per export. No logs, metrics or protobuf. One OpenLLMetry connection per workspace.",
    },
  },
  {
    vendor: "generic",
    name: "Generic collector",
    category: "cloud",
    description:
      "Any system that can send a signed webhook. Use this for cloud providers, message brokers and internal services with no dedicated connector.",
    authMode: "webhook_handover",
    docs: {
      setup: [
        "Connect here. InsideMap mints a webhook URL and a signing secret — the secret is shown once.",
        "POST the published envelope: `source`, `eventType`, `timestamp`, and optionally entity, outcome and payload.",
        "Sign the body with HMAC-SHA256 using the signing secret.",
      ],
      events:
        "Whatever you send that matches the published envelope. Unknown top-level keys are rejected rather than silently dropped.",
      stores:
        "The envelope fields you send. Payload keys marked sensitive are redacted.",
      limits:
        "This is InsightOS's own contract, not a vendor format. Losing the secret means rotating it. One generic collector per workspace.",
    },
  },
] as const;

export function findCatalogueEntry(vendor: string): CatalogueEntry | undefined {
  return CATALOGUE.find((entry) => entry.vendor === vendor);
}

/**
 * Settings keys the authorization flow owns.
 *
 * Written when a resource is selected, and refused by `PATCH /integrations/:id`:
 * an operator who edited `subscriptionId` in the Configure dialog would leave a
 * webhook at the provider that InsideMap can no longer find, and therefore can
 * never remove.
 *
 * Lives here, in the leaf module both services already import, rather than in
 * either of them — the writer and the enforcer must agree on this list.
 */
export const MANAGED_SETTING_KEYS = ["repository", "subscriptionId", "teamId", "teamName"] as const;
