"use client";

import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import type { CatalogueEntry } from "@/lib/api/integrations.api";
import { IntegrationVendorIcon } from "./integration-icon";

export function authModeLabel(mode: CatalogueEntry["authMode"]): string {
  if (mode === "oauth") return "OAuth";
  if (mode === "connection") return "Database";
  if (mode === "webhook_handover") return "Webhook";
  if (mode === "github_app") return "GitHub App";
  if (mode === "api_key") return "API key";
  return mode;
}

/** Numbered setup from the catalogue. Used in the docs dialog and the connect wizard. */
export function ConnectorSetupSteps({ steps }: { steps: string[] }) {
  return (
    <ol className="space-y-2">
      {steps.map((step, index) => (
        <li key={step} className="flex gap-2.5 text-[0.8125rem] leading-relaxed text-muted-foreground">
          <span
            data-numeric
            className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-2xs font-medium text-foreground"
          >
            {index + 1}
          </span>
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );
}

function DocsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <p className="eyebrow">{title}</p>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/**
 * Operator guide for one catalogue vendor.
 *
 * Copy lives on the catalogue. This dialog only lays it out. Connect is optional
 * so a card that is already connected can open the same text without offering
 * to add another.
 */
export function ConnectorDocsDialog({
  entry,
  open,
  onOpenChange,
  onConnect,
}: {
  entry: CatalogueEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnect?: () => void;
}) {
  if (!entry) return null;

  const offerConnect = Boolean(onConnect) && entry.available && !entry.connected;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg overflow-hidden p-0">
        <div className="border-b border-border px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <IntegrationVendorIcon vendor={entry.vendor} className="size-7" />
            {entry.name}
            <Badge variant="outline">
              {entry.available ? authModeLabel(entry.authMode) : "In development"}
            </Badge>
          </DialogTitle>
          <DialogDescription className="mt-1.5">{entry.description}</DialogDescription>
        </div>
        <div className="max-h-[60vh] space-y-5 overflow-y-auto px-5 py-4">
          <DocsSection title="Setup">
            <ConnectorSetupSteps steps={entry.docs.setup} />
          </DocsSection>
          <DocsSection title="Events">
            <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{entry.docs.events}</p>
          </DocsSection>
          <DocsSection title="What InsideMap stores">
            <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{entry.docs.stores}</p>
          </DocsSection>
          {entry.docs.limits && (
            <DocsSection title="Limits">
              <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{entry.docs.limits}</p>
            </DocsSection>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border bg-surface-sunken px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {offerConnect && (
            <Button
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onConnect?.();
              }}
            >
              Connect
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
