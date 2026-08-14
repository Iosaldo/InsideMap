import { INTEGRATIONS } from "@/mocks/organization";
import { matchesSearch } from "@/lib/utils";
import type { Integration, IntegrationCategory } from "@/types/organization";
import { notFound, request } from "./client";

export interface IntegrationQuery {
  search?: string;
  categories?: IntegrationCategory[];
}

export function listIntegrations(query: IntegrationQuery = {}): Promise<Integration[]> {
  return request(() =>
    INTEGRATIONS.filter((integration) => {
      if (query.categories?.length && !query.categories.includes(integration.category)) return false;
      return matchesSearch(query.search, integration.name, integration.vendor, integration.description);
    }),
  );
}

export function getIntegration(id: string): Promise<Integration> {
  return request(() => {
    const integration = INTEGRATIONS.find((i) => i.id === id);
    if (!integration) notFound("integration");
    return integration;
  });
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
