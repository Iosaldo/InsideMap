import type { IntegrationCategory } from "../../ports";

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
 */

export interface CatalogueEntry {
  vendor: string;
  name: string;
  category: IntegrationCategory;
  description: string;
}

export const CATALOGUE: readonly CatalogueEntry[] = [
  {
    vendor: "stripe",
    name: "Stripe",
    category: "payments",
    description: "Payment intents, charges and payout events as they settle.",
  },
  {
    vendor: "postgres",
    name: "PostgreSQL",
    category: "databases",
    description: "Change events emitted by a database trigger or logical replication feed.",
  },
  {
    vendor: "github",
    name: "GitHub",
    category: "development",
    description: "Pull requests, deployments and workflow runs.",
  },
  {
    vendor: "slack",
    name: "Slack",
    category: "communication",
    description: "Channel activity and workflow steps that mark handoffs between teams.",
  },
  {
    vendor: "microsoft-teams",
    name: "Microsoft Teams",
    category: "communication",
    description: "Message and meeting events from the workspaces you connect.",
  },
  {
    vendor: "jira",
    name: "Jira",
    category: "productivity",
    description: "Issue transitions, which is where most process delay becomes visible.",
  },
  {
    vendor: "notion",
    name: "Notion",
    category: "productivity",
    description: "Page and database updates for processes that run on documents.",
  },
  {
    vendor: "google-workspace",
    name: "Google Workspace",
    category: "productivity",
    description: "Drive and Calendar activity.",
  },
  {
    vendor: "generic",
    name: "Generic collector",
    category: "cloud",
    description:
      "Any system that can send a signed webhook. Use this for cloud providers, message brokers and internal services with no dedicated connector.",
  },
] as const;

export function findCatalogueEntry(vendor: string): CatalogueEntry | undefined {
  return CATALOGUE.find((entry) => entry.vendor === vendor);
}
