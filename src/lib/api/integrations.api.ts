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

/** Categories that exist in the catalogue, even when nothing is connected in them. */
export const INTEGRATION_CATEGORIES: Array<{ key: IntegrationCategory; label: string }> = [
  { key: "development", label: "Development" },
  { key: "communication", label: "Communication" },
  { key: "payments", label: "Payments" },
  { key: "databases", label: "Databases" },
  { key: "cloud", label: "Cloud" },
  { key: "productivity", label: "Productivity" },
];
