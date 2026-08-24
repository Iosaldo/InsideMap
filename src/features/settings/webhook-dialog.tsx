"use client";

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import { useCreateWebhook } from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import type { WebhookFormat } from "@/types/organization";

/**
 * Pointing InsideMap at a chat channel.
 *
 * Slack and Teams both issue an incoming-webhook URL that anything can POST to,
 * which is why this asks for a URL rather than running an OAuth flow: no app to
 * register, no bot token for InsideMap to hold, and nothing to revoke beyond the
 * URL itself.
 *
 * That is also why the URL is treated as a secret here — it *is* the credential,
 * and anyone holding it can post into the channel. It is never read back after
 * this dialog.
 */

const FORMATS: Array<{ value: WebhookFormat; label: string; hint: string }> = [
  {
    value: "slack",
    label: "Slack",
    hint: "Create an incoming webhook in Slack, then paste its URL. Signals arrive as messages.",
  },
  {
    value: "teams",
    label: "Microsoft Teams",
    hint: "Add an Incoming Webhook connector to a channel and paste its URL.",
  },
  {
    value: "generic",
    label: "Anything else",
    hint: "Your own endpoint. Receives the signal as JSON, signed so you can verify it came from us.",
  },
];

export function WebhookDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const create = useCreateWebhook();

  const [format, setFormat] = useState<WebhookFormat>("slack");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  /**
   * Shown once, kept until the dialog is closed.
   *
   * The only moment this secret exists outside the database. A toast that
   * dismisses itself would cost somebody a rotation.
   */
  const [secret, setSecret] = useState<string | null>(null);

  function reset() {
    setUrl("");
    setName("");
    setFormat("slack");
    setFailure(null);
    setSecret(null);
    create.reset();
  }

  async function submit() {
    if (create.isPending || url.trim() === "") return;
    setFailure(null);

    try {
      const result = await create.mutateAsync({
        url: url.trim(),
        format,
        ...(name.trim() ? { name: name.trim() } : {}),
      });

      if (result.signingSecret) {
        setSecret(result.signingSecret);
        return;
      }

      toast.success(`${result.webhook.name} will receive raised signals`);
      onOpenChange(false);
      reset();
    } catch (error) {
      setFailure(
        error instanceof ApiError
          ? (error.detail ?? error.message)
          : "That destination could not be added.",
      );
    }
  }

  const selected = FORMATS.find((entry) => entry.value === format);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (create.isPending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <div className="border-b border-border p-4">
          <DialogTitle>{secret ? "Endpoint added" : "Send signals somewhere"}</DialogTitle>
          <DialogDescription className="mt-1">
            {secret
              ? "Store this signing secret now — it is not shown again."
              : "InsideMap will POST here whenever a signal is raised."}
          </DialogDescription>
        </div>

        {secret ? (
          <div className="space-y-3 p-4">
            <div>
              <p className="eyebrow">Signing secret</p>
              <p
                data-numeric
                className="mt-1 break-all rounded-md border border-border bg-surface-inset px-3 py-2 text-2xs"
              >
                {secret}
              </p>
            </div>
            <p className="flex items-start gap-2 rounded-md border border-warn-border bg-warn-bg px-3 py-2 text-2xs text-warn">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                Verify the <span className="font-mono">X-InsideMap-Signature</span> header with this
                secret. It cannot be read back — recovering it means removing the endpoint and
                adding it again.
              </span>
            </p>
            <div className="flex justify-end">
              <Button
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  reset();
                }}
              >
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 p-4">
            <div className="space-y-1.5">
              <p className="eyebrow">Destination</p>
              <div className="flex flex-wrap gap-1.5">
                {FORMATS.map((entry) => (
                  <Button
                    key={entry.value}
                    size="xs"
                    variant={format === entry.value ? "default" : "outline"}
                    onClick={() => setFormat(entry.value)}
                    disabled={create.isPending}
                  >
                    {entry.label}
                  </Button>
                ))}
              </div>
              <p className="text-2xs text-muted-foreground">{selected?.hint}</p>
            </div>

            <div className="space-y-1.5">
              <label className="eyebrow" htmlFor="webhook-url">
                Webhook URL
              </label>
              <Input
                id="webhook-url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://hooks.slack.com/services/…"
                autoComplete="off"
                disabled={create.isPending}
              />
              <p className="text-2xs text-muted-foreground">
                {format === "generic"
                  ? "Must be https. Internal and loopback addresses are refused."
                  : "Treat this like a password — anyone holding it can post to the channel."}
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="eyebrow" htmlFor="webhook-name">
                Name <span className="font-normal text-faint-foreground">(optional)</span>
              </label>
              <Input
                id="webhook-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="#ops-alerts"
                maxLength={80}
                disabled={create.isPending}
              />
            </div>

            {failure && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{failure}</span>
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={create.isPending}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={submit}
                disabled={create.isPending || url.trim() === ""}
                className={cn(create.isPending && "cursor-wait")}
              >
                {create.isPending && <Loader2 className="animate-spin" />}
                {create.isPending ? "Adding…" : "Add endpoint"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
