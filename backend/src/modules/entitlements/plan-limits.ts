import type { Plan } from "../../domain/accounts/account";
import { PLANS } from "../../domain/accounts/account";

/**
 * Catalogue of commercial entitlements.
 *
 * Handlers ask `EntitlementsService`; they do not branch on plan names.
 * Enterprise defaults are the Growth ceiling with identity flags on — custom
 * contracts override individual keys, they do not replace this map.
 *
 * `null` on a count means unlimited. Retention caps stay finite.
 */

export type EntitlementKey =
  | "MAX_USERS"
  | "MAX_PROCESSES"
  | "MAX_EVENTS_MONTH"
  | "MAX_EVENTS_MINUTE"
  | "MAX_INTEGRATIONS"
  | "MAX_SIMULATIONS_MONTH"
  | "EVENT_RETENTION_DAYS"
  | "SIGNAL_RETENTION_DAYS"
  | "AUDIT_RETENTION_DAYS"
  | "API_ACCESS"
  | "WEBHOOK_ACCESS"
  | "ADVANCED_RBAC"
  | "ADVANCED_DETECTION"
  | "ADVANCED_ANALYTICS"
  | "SSO"
  | "SCIM"
  | "CUSTOM_ROLES"
  | "CUSTOM_INTEGRATIONS"
  | "DEDICATED_SUPPORT"
  | "CUSTOM_SLA";

export const ENTITLEMENT_KEYS = [
  "MAX_USERS",
  "MAX_PROCESSES",
  "MAX_EVENTS_MONTH",
  "MAX_EVENTS_MINUTE",
  "MAX_INTEGRATIONS",
  "MAX_SIMULATIONS_MONTH",
  "EVENT_RETENTION_DAYS",
  "SIGNAL_RETENTION_DAYS",
  "AUDIT_RETENTION_DAYS",
  "API_ACCESS",
  "WEBHOOK_ACCESS",
  "ADVANCED_RBAC",
  "ADVANCED_DETECTION",
  "ADVANCED_ANALYTICS",
  "SSO",
  "SCIM",
  "CUSTOM_ROLES",
  "CUSTOM_INTEGRATIONS",
  "DEDICATED_SUPPORT",
  "CUSTOM_SLA",
] as const satisfies readonly EntitlementKey[];

export type EntitlementFeature =
  | "apiAccess"
  | "webhookAccess"
  | "advancedRbac"
  | "advancedDetection"
  | "advancedAnalytics"
  | "sso"
  | "scim"
  | "customRoles"
  | "customIntegrations"
  | "dedicatedSupport"
  | "customSla";

export interface PlanLimits {
  members: number | null;
  processes: number | null;
  eventsPerMonth: number | null;
  eventsPerMinute: number;
  integrations: number | null;
  simulationsPerMonth: number | null;
  eventRetentionDays: number;
  signalRetentionDays: number;
  auditRetentionDays: number;
  apiAccess: boolean;
  webhookAccess: boolean;
  advancedRbac: boolean;
  advancedDetection: boolean;
  advancedAnalytics: boolean;
  sso: boolean;
  scim: boolean;
  customRoles: boolean;
  customIntegrations: boolean;
  dedicatedSupport: boolean;
  customSla: boolean;
}

export const FEATURE_TO_KEY: Readonly<Record<EntitlementFeature, EntitlementKey>> = {
  apiAccess: "API_ACCESS",
  webhookAccess: "WEBHOOK_ACCESS",
  advancedRbac: "ADVANCED_RBAC",
  advancedDetection: "ADVANCED_DETECTION",
  advancedAnalytics: "ADVANCED_ANALYTICS",
  sso: "SSO",
  scim: "SCIM",
  customRoles: "CUSTOM_ROLES",
  customIntegrations: "CUSTOM_INTEGRATIONS",
  dedicatedSupport: "DEDICATED_SUPPORT",
  customSla: "CUSTOM_SLA",
};

export const NUMERIC_TO_KEY = {
  members: "MAX_USERS",
  processes: "MAX_PROCESSES",
  eventsPerMonth: "MAX_EVENTS_MONTH",
  eventsPerMinute: "MAX_EVENTS_MINUTE",
  integrations: "MAX_INTEGRATIONS",
  simulationsPerMonth: "MAX_SIMULATIONS_MONTH",
  eventRetentionDays: "EVENT_RETENTION_DAYS",
  signalRetentionDays: "SIGNAL_RETENTION_DAYS",
  auditRetentionDays: "AUDIT_RETENTION_DAYS",
} as const satisfies Record<string, EntitlementKey>;

/** Public prices in euro cents. Enterprise is “from” — no self-serve amount. */
export const PLAN_PRICES = Object.freeze({
  free: { monthlyCents: 0, yearlyCents: 0 },
  starter: { monthlyCents: 1_900, yearlyCents: 19_000 },
  growth: { monthlyCents: 4_900, yearlyCents: 49_000 },
  business: { monthlyCents: 14_900, yearlyCents: 149_000 },
  enterprise: { monthlyCents: 50_000, yearlyCents: null },
} as const);

export const PLAN_LIMITS: Readonly<Record<Plan, PlanLimits>> = Object.freeze({
  free: {
    members: 2,
    processes: 3,
    eventsPerMonth: 1_000,
    eventsPerMinute: 30,
    integrations: 2,
    simulationsPerMonth: 3,
    eventRetentionDays: 7,
    signalRetentionDays: 14,
    auditRetentionDays: 7,
    apiAccess: false,
    webhookAccess: false,
    advancedRbac: false,
    advancedDetection: false,
    advancedAnalytics: false,
    sso: false,
    scim: false,
    customRoles: false,
    customIntegrations: false,
    dedicatedSupport: false,
    customSla: false,
  },
  starter: {
    members: 5,
    processes: 15,
    eventsPerMonth: 25_000,
    eventsPerMinute: 120,
    integrations: 5,
    simulationsPerMonth: 25,
    eventRetentionDays: 90,
    signalRetentionDays: 90,
    auditRetentionDays: 90,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: false,
    advancedDetection: false,
    advancedAnalytics: false,
    sso: false,
    scim: false,
    customRoles: false,
    customIntegrations: false,
    dedicatedSupport: false,
    customSla: false,
  },
  growth: {
    members: 20,
    processes: 100,
    eventsPerMonth: 250_000,
    eventsPerMinute: 600,
    integrations: 15,
    simulationsPerMonth: null,
    eventRetentionDays: 365,
    signalRetentionDays: 365,
    auditRetentionDays: 365,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: true,
    advancedDetection: true,
    advancedAnalytics: true,
    sso: false,
    scim: false,
    customRoles: false,
    customIntegrations: false,
    dedicatedSupport: false,
    customSla: false,
  },
  business: {
    members: 50,
    processes: 250,
    eventsPerMonth: 1_000_000,
    eventsPerMinute: 2_000,
    integrations: 30,
    simulationsPerMonth: null,
    eventRetentionDays: 365,
    signalRetentionDays: 365,
    auditRetentionDays: 365,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: true,
    advancedDetection: true,
    advancedAnalytics: true,
    sso: false,
    scim: false,
    customRoles: false,
    customIntegrations: false,
    dedicatedSupport: false,
    customSla: false,
  },
  enterprise: {
    members: null,
    processes: null,
    eventsPerMonth: null,
    eventsPerMinute: 6_000,
    integrations: null,
    simulationsPerMonth: null,
    eventRetentionDays: 365,
    signalRetentionDays: 730,
    auditRetentionDays: 730,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: true,
    advancedDetection: true,
    advancedAnalytics: true,
    sso: true,
    scim: true,
    customRoles: true,
    customIntegrations: true,
    dedicatedSupport: true,
    customSla: true,
  },
});

const PLAN_SET: ReadonlySet<string> = new Set(PLANS);

export function limitsFor(plan: string): PlanLimits {
  if (PLAN_SET.has(plan)) return PLAN_LIMITS[plan as Plan];
  return PLAN_LIMITS.free;
}

export interface EntitlementOverrideInput {
  key: EntitlementKey;
  numberValue?: number | null;
  boolValue?: boolean | null;
}

export function applyOverrides(
  base: PlanLimits,
  overrides: readonly EntitlementOverrideInput[],
): PlanLimits {
  if (overrides.length === 0) return base;
  const next: PlanLimits = { ...base };

  for (const override of overrides) {
    switch (override.key) {
      case "MAX_USERS":
        next.members = override.numberValue ?? null;
        break;
      case "MAX_PROCESSES":
        next.processes = override.numberValue ?? null;
        break;
      case "MAX_EVENTS_MONTH":
        next.eventsPerMonth = override.numberValue ?? null;
        break;
      case "MAX_EVENTS_MINUTE":
        if (override.numberValue != null) next.eventsPerMinute = override.numberValue;
        break;
      case "MAX_INTEGRATIONS":
        next.integrations = override.numberValue ?? null;
        break;
      case "MAX_SIMULATIONS_MONTH":
        next.simulationsPerMonth = override.numberValue ?? null;
        break;
      case "EVENT_RETENTION_DAYS":
        if (override.numberValue != null) next.eventRetentionDays = override.numberValue;
        break;
      case "SIGNAL_RETENTION_DAYS":
        if (override.numberValue != null) next.signalRetentionDays = override.numberValue;
        break;
      case "AUDIT_RETENTION_DAYS":
        if (override.numberValue != null) next.auditRetentionDays = override.numberValue;
        break;
      case "API_ACCESS":
        next.apiAccess = override.boolValue === true;
        break;
      case "WEBHOOK_ACCESS":
        next.webhookAccess = override.boolValue === true;
        break;
      case "ADVANCED_RBAC":
        next.advancedRbac = override.boolValue === true;
        break;
      case "ADVANCED_DETECTION":
        next.advancedDetection = override.boolValue === true;
        break;
      case "ADVANCED_ANALYTICS":
        next.advancedAnalytics = override.boolValue === true;
        break;
      case "SSO":
        next.sso = override.boolValue === true;
        break;
      case "SCIM":
        next.scim = override.boolValue === true;
        break;
      case "CUSTOM_ROLES":
        next.customRoles = override.boolValue === true;
        break;
      case "CUSTOM_INTEGRATIONS":
        next.customIntegrations = override.boolValue === true;
        break;
      case "DEDICATED_SUPPORT":
        next.dedicatedSupport = override.boolValue === true;
        break;
      case "CUSTOM_SLA":
        next.customSla = override.boolValue === true;
        break;
    }
  }

  return next;
}

export const AUDIT_RETENTION_FLOOR_DAYS = PLAN_LIMITS.free.auditRetentionDays;
