import { INTEGRATIONS } from "@/mocks/organization";
import { matchesSearch } from "@/lib/utils";
import type { Integration, IntegrationCategory } from "@/types/organization";
import { http, notFound, resolve } from "./client";

/**
 * The API derives an integration from what a source actually delivered, so it
 * reports nulls where the console types numbers: a source that delivered nothing
 * has no error rate to divide and no lag to measure.
 */
interface WireIntegration extends Omit<Integration, "category" | "errorRatePct" | "ingestLagSeconds" | "connectedAt" | "lastEventAt" | "scopes"> {
  category: string;
  connectedAt: number | null;
  lastEventAt: number | null;
  errorRatePct: number | null;
  ingestLagSeconds: number | null;
}

function toIntegration(wire: WireIntegration): Integration {
  return {
    ...wire,
    category: wire.category as IntegrationCategory,
    connectedAt: wire.connectedAt ?? 0,
    lastEventAt: wire.lastEventAt ?? 0,
    errorRatePct: wire.errorRatePct ?? 0,
    ingestLagSeconds: wire.ingestLagSeconds ?? 0,
    // Scopes belong to the credential, not the source, and the credentials API
    // does not exist yet. Empty says "not known here" rather than naming grants
    // this endpoint cannot see.
    scopes: [],
  };
}

export interface IntegrationQuery {
  search?: string;
  categories?: IntegrationCategory[];
}

export function listIntegrations(query: IntegrationQuery = {}): Promise<Integration[]> {
  return resolve(
    () =>
      INTEGRATIONS.filter((integration) => {
        if (query.categories?.length && !query.categories.includes(integration.category)) return false;
        return matchesSearch(query.search, integration.name, integration.vendor, integration.description);
      }),
    async () => {
      const wire = await http<WireIntegration[]>("/integrations");
      // The endpoint has no filters — the set is small enough that filtering it
      // over the wire would cost a round trip to save nothing.
      return wire.map(toIntegration).filter((integration) => {
        if (query.categories?.length && !query.categories.includes(integration.category)) return false;
        return matchesSearch(query.search, integration.name, integration.vendor, integration.description);
      });
    },
  );
}

export function getIntegration(id: string): Promise<Integration> {
  return resolve(
    () => {
      const integration = INTEGRATIONS.find((i) => i.id === id);
      if (!integration) notFound("integration");
      return integration;
    },
    async () => toIntegration(await http(`/integrations/${encodeURIComponent(id)}`)),
  );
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
