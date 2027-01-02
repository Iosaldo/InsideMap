import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Vendor marks for the integrations catalogue.
 *
 * Inline paths rather than a brand-icon package: the catalogue is a short,
 * known list, and a dependency for nine logos would be load-bearing for
 * nothing. `currentColor` so the tile can go critical without a second asset.
 */

const ICONS: Record<string, ReactNode> = {
  github: (
    <path d="M12 2C6.477 2 2 6.477 2 12c0 4.42 2.865 8.166 6.839 9.489.5.092.682-.217.682-.482 0-.237-.009-.868-.014-1.703-2.782.604-3.369-1.342-3.369-1.342-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.03 1.531 1.03.892 1.529 2.341 1.087 2.91.831.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.56 9.56 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12c0-5.523-4.477-10-10-10Z" />
  ),
  stripe: (
    <path d="M13.479 9.883c-1.626-.604-2.512-1.067-2.512-1.803 0-.622.566-.858 1.508-.858 1.756 0 3.553.673 4.793 1.282l.69-4.23C16.598 3.55 14.115 3 11.984 3 8.447 3 6.08 4.867 6.08 8.006c0 3.096 2.424 4.192 4.017 5.044 1.848.993 2.47 1.627 2.47 2.51 0 .752-.652 1.208-1.846 1.208-1.591 0-3.294-.52-4.64-1.234l-.7 4.295C7.076 20.434 9.527 21 11.743 21c3.753 0 6.215-1.848 6.215-5.037-.008-2.568-1.576-4.356-4.479-5.08Z" />
  ),
  postgres: (
    <path d="M12.9 2.1c-1.3-.1-2.5.2-3.6.9-1.8 1.1-3 3.1-3.3 5.5-.3 2.1.1 4.3.9 6.2.3.7.2 1.1-.2 1.6-.6.8-.8 1.8-.5 2.8.4 1.6 1.8 2.7 3.5 2.8 2.1.2 3.8-.9 4.7-2.8.3-.7.8-1 1.5-1 1.7.1 2.6-1.2 2.7-2.8.2-2.1-.8-3.9-1.4-5.9-.4-1.5-.4-3.1.2-4.5-1.3-.6-2.8-.8-4.5-.8Zm-.5 5.4c.7 0 1.3.5 1.3 1.2s-.6 1.2-1.3 1.2-1.3-.5-1.3-1.2.6-1.2 1.3-1.2Z" />
  ),
  slack: (
    <>
      <path d="M8.5 12.7a1.7 1.7 0 1 1-1.7-1.7h1.7v1.7Zm.9 0A1.7 1.7 0 1 1 12.8 14.4v-1.7H9.4Z" />
      <path d="M11.3 5.6A1.7 1.7 0 1 1 13 3.9v1.7h-1.7Zm0 .9A1.7 1.7 0 1 1 9.6 9.9h1.7V6.5Z" />
      <path d="M18.4 11.3A1.7 1.7 0 1 1 20.1 13h-1.7v-1.7Zm-.9 0A1.7 1.7 0 1 1 14.1 9.6v1.7h3.4Z" />
      <path d="M12.7 18.4A1.7 1.7 0 1 1 11 20.1v-1.7h1.7Zm0-.9A1.7 1.7 0 1 1 14.4 14.1h-1.7v3.4Z" />
    </>
  ),
  "microsoft-teams": (
    <>
      <rect x="2.5" y="8" width="11" height="12" rx="1.2" />
      <circle cx="16.5" cy="6.2" r="2.1" />
      <path d="M13.2 9.5h6.2c.8 0 1.4.6 1.4 1.4v4.2c0 2-1.8 3.6-4.1 3.6-1.4 0-2.6-.6-3.3-1.5V9.5h-.2Z" />
    </>
  ),
  jira: (
    <path d="M12.3 3 6.1 9.2a4.2 4.2 0 0 0 0 5.9L12.3 21l3.7-3.7-6.2-6.2 6.2-6.2L12.3 3Zm5.6 5.6-2.8 2.8 2.8 2.8L21 11.4a4.2 4.2 0 0 0 0-5.9L17.9 8.6Z" />
  ),
  notion: (
    <path d="M5.2 4.4 16.7 3c.6-.1 1 .1 1.3.5l2.6 3.2c.2.3.2.5.2.8v12.3c0 .6-.2 1.1-1.1 1.2l-10.3 1.5c-.4.1-.8 0-1.1-.3L5 19.3c-.3-.3-.4-.6-.4-1V5.4c0-.5.2-.9.6-1Zm1.6 1.7v11.4l2.3 1.1V6.7l-.4.1-1.9-.7Zm4.1.6v12.1l6.7-1V8.2l-1.5-1.8-5.2 1.3Z" />
  ),
  "google-workspace": (
    <>
      <path d="M12 11.1v2.8h7.3c-.3 1.8-2.1 5.2-7.3 5.2A7.1 7.1 0 1 1 12 4.9c2 0 3.4.9 4.2 1.6l2.3-2.2C16.9 2.7 14.7 1.7 12 1.7 6.5 1.7 2 6.2 2 12s4.5 10.3 10 10.3c5.8 0 9.6-4.1 9.6-9.8 0-.7-.1-1.2-.2-1.7H12Z" />
    </>
  ),
  openllmetry: (
    <>
      <circle cx="7" cy="12" r="2.2" />
      <circle cx="17" cy="7" r="2.2" />
      <circle cx="17" cy="17" r="2.2" />
      <path
        d="M9 11.2 15 8.2M9 12.8 15 15.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  generic: (
    <path
      d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
};

export function IntegrationVendorIcon({
  vendor,
  className,
  tone = "default",
}: {
  vendor: string;
  className?: string;
  tone?: "default" | "critical";
}) {
  return (
    <span
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-md border",
        tone === "critical"
          ? "border-critical-border bg-critical-bg text-critical"
          : "border-border bg-surface-inset text-muted-foreground",
        className,
      )}
      aria-hidden
    >
      <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
        {ICONS[vendor] ?? ICONS.generic}
      </svg>
    </span>
  );
}
