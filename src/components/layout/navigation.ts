import {
  Activity,
  BookLock,
  Boxes,
  FlaskConical,
  Gauge,
  LayoutGrid,
  Lightbulb,
  Plug,
  Radar,
  CreditCard,
  Settings,
  Sparkles,
  Users,
  Waypoints,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Key into the live badge counts resolved by the sidebar. */
  badge?: "signals" | "recommendations" | "risks";
  description: string;
}

export interface NavSection {
  label: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    label: "Monitor",
    items: [
      {
        href: "/dashboard",
        label: "Overview",
        icon: LayoutGrid,
        description: "Operational state, emerging risks and priority actions",
      },
      {
        href: "/katta",
        label: "Katta",
        icon: Sparkles,
        description: "Ask what is happening. Katta reads the process and does not change it",
      },
      {
        href: "/processes",
        label: "Process Intelligence",
        icon: Gauge,
        description: "Every monitored process ranked by health",
        badge: "risks",
      },
      {
        href: "/process-map",
        label: "Process Map",
        icon: Waypoints,
        description: "Graph view of process topology and dependencies",
      },
      {
        href: "/events",
        label: "Events",
        icon: Activity,
        description: "Raw operational event stream",
      },
    ],
  },
  {
    label: "Act",
    items: [
      {
        href: "/signals",
        label: "Signals",
        icon: Radar,
        description: "Detected anomalies with supporting evidence",
        badge: "signals",
      },
      {
        href: "/recommendations",
        label: "Recommendations",
        icon: Lightbulb,
        description: "Proposed changes awaiting a decision",
        badge: "recommendations",
      },
      {
        href: "/simulations",
        label: "Simulations",
        icon: FlaskConical,
        description: "Test operational changes before applying them",
      },
    ],
  },
  {
    label: "Configure",
    items: [
      {
        href: "/integrations",
        label: "Integrations",
        icon: Plug,
        description: "Connected systems and ingestion health",
      },
      { href: "/team", label: "Team", icon: Users, description: "Members, roles and access" },
      {
        href: "/audit",
        label: "Audit Log",
        icon: BookLock,
        description: "Immutable record of workspace actions",
      },
      {
        href: "/settings",
        label: "Settings",
        icon: Settings,
        description: "Organization, security and data retention",
      },
      {
        href: "/settings/billing",
        label: "Billing",
        icon: CreditCard,
        description: "Plan, usage and subscription",
      },
    ],
  },
];

export const ALL_NAV_ITEMS = NAV_SECTIONS.flatMap((section) => section.items);

/** Mobile keeps only the surfaces that make sense on a phone during an incident. */
export const MOBILE_PRIORITY_HREFS = ["/dashboard", "/signals", "/recommendations", "/processes"];

export const BRAND_ICON = Boxes;

/**
 * Breadcrumb labels for route segments that are not navigation entries.
 * Dynamic segments resolve their own label from loaded data.
 */
export const SEGMENT_LABELS: Record<string, string> = {
  dashboard: "Overview",
  katta: "Katta",
  processes: "Process Intelligence",
  "process-map": "Process Map",
  events: "Events",
  signals: "Signals",
  recommendations: "Recommendations",
  simulations: "Simulations",
  integrations: "Integrations",
  team: "Team",
  audit: "Audit Log",
  settings: "Settings",
  billing: "Billing",
};
