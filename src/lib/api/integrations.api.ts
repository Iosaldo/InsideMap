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

/** One connector the platform can receive from. */
export interface CatalogueEntry {
  vendor: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  /** A row already exists for this vendor, in any state. */
  connected: boolean;
  integrationId: string | null;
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
  webhookUrl: string;
  signingSecret: string;
}

export function createIntegration(input: {
  vendor: string;
  name?: string;
  externalId?: string;
}): Promise<CreatedIntegration> {
  return http<CreatedIntegration>("/integrations", {
    method: "POST",
    body: JSON.stringify(input),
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
