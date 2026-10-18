/**
 * Prepared status view.
 *
 * This file is not a probe. Every service stays "unmonitored" until a live
 * feed replaces `STATUS_SNAPSHOT`. Keep the same shape when that happens.
 */

export type StatusLevel =
  | "operational"
  | "degraded"
  | "partial_outage"
  | "major_outage"
  | "maintenance"
  | "unmonitored";

export interface StatusService {
  id: string;
  name: string;
  description: string;
  status: StatusLevel;
}

export const STATUS_LABEL: Record<StatusLevel, string> = {
  operational: "Operational",
  degraded: "Degraded performance",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  maintenance: "Maintenance",
  unmonitored: "Not monitored",
};

export const STATUS_SNAPSHOT: {
  updatedAt: string;
  live: false;
  services: StatusService[];
} = {
  updatedAt: "2026-09-24T00:00:00.000Z",
  live: false,
  services: [
    { id: "api", name: "API", description: "Public HTTP API.", status: "unmonitored" },
    { id: "website", name: "Website", description: "Marketing and legal pages.", status: "unmonitored" },
    { id: "dashboard", name: "Dashboard", description: "Signed-in console.", status: "unmonitored" },
    { id: "auth", name: "Authentication", description: "Sign-in, sessions, and multi-factor.", status: "unmonitored" },
    { id: "database", name: "Database", description: "Primary data store.", status: "unmonitored" },
    { id: "connectors", name: "Connectors", description: "Inbound webhooks and outbound connectors.", status: "unmonitored" },
    { id: "payments", name: "Payments", description: "Stripe checkout and the billing portal.", status: "unmonitored" },
  ],
};

export function overallStatus(services: StatusService[]): StatusLevel {
  const rank: StatusLevel[] = [
    "major_outage",
    "partial_outage",
    "degraded",
    "maintenance",
    "operational",
    "unmonitored",
  ];
  for (const level of rank) {
    if (services.some((service) => service.status === level)) return level;
  }
  return "unmonitored";
}
