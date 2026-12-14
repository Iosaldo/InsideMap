"use client";

import { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import { useBeginIntegrationOAuth, useCreateIntegration } from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import type { CatalogueEntry, CreatedIntegration } from "@/lib/api/integrations.api";
import { IntegrationVendorIcon } from "./integration-icon";
import { ConnectorSetupSteps } from "./connector-docs-dialog";
import { PostgresConnectDialog } from "./postgres-connect-dialog";
import type { Integration } from "@/types/organization";
import { isSafeHttpUrl } from "@/lib/safe-url";

/**
 * Routes a catalogue card to the right setup flow.
 *
 * The grid stays a grid. Auth mode, not vendor, chooses the steps, so a later
 * MySQL connector reuses the connection wizard without rewriting the page.
 */
export function ConnectWizard({
  entry,
  open,
  onOpenChange,
}: {
  entry: CatalogueEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!entry) return null;

  if (entry.authMode === "connection" && entry.vendor === "postgres") {
    return (
      <PostgresConnectDialog
        entry={entry}
        open={open}
        onOpenChange={onOpenChange}
      />
    );
  }

  if (entry.authMode === "oauth") {
    return (
      <OAuthConnectDialog entry={entry} open={open} onOpenChange={onOpenChange} />
    );
  }

  return <HandoverConnectDialog entry={entry} open={open} onOpenChange={onOpenChange} />;
}

export function PostgresConfigureDialog({
  entry,
  integration,
  open,
  onOpenChange,
  startAt,
}: {
  entry: CatalogueEntry;
  integration: Integration;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  startAt: "connection" | "tables" | "mapping";
}) {
  return (
    <PostgresConnectDialog
      entry={entry}
      integration={integration}
      open={open}
      onOpenChange={onOpenChange}
      startAt={startAt}
    />
  );
}

function OAuthConnectDialog({
  entry,
  open,
  onOpenChange,
}: {
  entry: CatalogueEntry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const authorize = useBeginIntegrationOAuth();
  const [failure, setFailure] = useState<string | null>(null);
  const grant = entry.oauth;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <div className="border-b border-border p-4">
          <DialogTitle className="flex items-center gap-2">
            <IntegrationVendorIcon vendor={entry.vendor} className="size-7" />
            Authorize {entry.name}?
          </DialogTitle>
          <DialogDescription className="mt-1">
            Read this grant before leaving. The consent screen at the provider is a bad place to see
            it for the first time.
          </DialogDescription>
        </div>
        <div className="space-y-4 p-4">
          {entry.docs.setup.length > 0 && <ConnectorSetupSteps steps={entry.docs.setup} />}
          <p className="flex items-start gap-2 rounded-md border border-border bg-surface-inset px-3 py-2.5 text-[0.8125rem] leading-relaxed">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span>{grant?.grantSummary ?? entry.description}</span>
          </p>
          {failure && (
            <p role="alert" className="text-[0.8125rem] text-critical">
              {failure}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={authorize.isPending}
              onClick={async () => {
                setFailure(null);
                try {
                  const start = await authorize.mutateAsync(entry.vendor);
                  if (!isSafeHttpUrl(start.url)) {
                    setFailure("The provider returned an unusable authorization URL.");
                    return;
                  }
                  window.location.assign(start.url);
                } catch (caught) {
                  setFailure(
                    caught instanceof ApiError
                      ? (caught.detail ?? caught.message)
                      : "Authorization could not be started. Try again.",
                  );
                }
              }}
            >
              {authorize.isPending && <Loader2 className="animate-spin" />}
              Continue to {entry.name}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HandoverConnectDialog({
  entry,
  open,
  onOpenChange,
}: {
  entry: CatalogueEntry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const connect = useCreateIntegration();
  const [created, setCreated] = useState<CreatedIntegration | null>(null);
  const secretName = entry.authMode === "api_key" ? "API key" : "signing secret";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setCreated(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <div className="border-b border-border p-4">
          <DialogTitle className="flex items-center gap-2">
            <IntegrationVendorIcon vendor={entry.vendor} className="size-7" />
            {created ? `${created.integration.name} connected` : `Connect ${entry.name}`}
          </DialogTitle>
          <DialogDescription className="mt-1">
            {created
              ? `Configure this endpoint at the provider. The ${secretName} is shown once.`
              : entry.description}
          </DialogDescription>
        </div>
        {created && created.webhookUrl && created.signingSecret ? (
          <div className="space-y-3 p-4">
            <CopyField
              label={entry.authMode === "api_key" ? "Traces endpoint" : "Webhook endpoint"}
              value={created.webhookUrl}
            />
            <CopyField
              label={entry.authMode === "api_key" ? "API key (X-API-Key)" : "Signing secret"}
              value={created.signingSecret}
            />
            <p className="text-2xs text-muted-foreground">
              The {secretName} is shown once and cannot be read back.
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 p-4">
            {entry.docs.setup.length > 0 && <ConnectorSetupSteps steps={entry.docs.setup} />}
            {connect.error && (
              <p role="alert" className="text-[0.8125rem] text-critical">
                {connect.error.message}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={connect.isPending}
                onClick={() =>
                  connect.mutate({ vendor: entry.vendor }, { onSuccess: setCreated })
                }
              >
                {connect.isPending && <Loader2 className="animate-spin" />}
                Connect
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="eyebrow">{label}</p>
      <p data-numeric className="mt-1 break-all rounded-md border border-border bg-surface-inset px-3 py-2 text-2xs">
        {value}
      </p>
    </div>
  );
}
