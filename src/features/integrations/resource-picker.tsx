"use client";

import { useState } from "react";
import { AlertTriangle, Loader2, Lock } from "lucide-react";
import { toast } from "sonner";

import { ErrorState } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import {
  useIntegrationResources,
  useSelectIntegrationResource,
} from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";

/**
 * Choosing what an authorized integration reads from.
 *
 * The last leg of connecting, and the one that actually does something: picking
 * here registers the webhook at the provider. Until it succeeds the integration
 * is not connected, because nothing is delivering — so this dialog stays open on
 * failure rather than closing over a half-finished connection.
 *
 * Only resources the granted token can genuinely subscribe to are listed; the
 * backend filters them, so an empty list is a real answer — the account has no
 * repository it can administer — and not a bug.
 */
export function ResourcePicker({
  integrationId,
  resourceLabel = "repository",
  open,
  onOpenChange,
}: {
  integrationId: string | null;
  /** What is being chosen, in the operator's words. */
  resourceLabel?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [failure, setFailure] = useState<string | null>(null);

  // Only fetched while the dialog is open — this call goes out to the provider.
  const { data, isLoading, error, refetch } = useIntegrationResources(
    open ? integrationId : null,
  );
  const select = useSelectIntegrationResource();

  const pickerCopy =
    resourceLabel === "channel"
      ? {
          description:
            "InsideMap will join the channel you pick. Events arrive through the Slack app Request URL.",
          empty:
            "No channel on this workspace can be joined with the current grant. Invite the bot to private channels, then try again.",
          success: "InsideMap joined the channel. Events will appear as Slack delivers them.",
        }
      : {
          description:
            "InsideMap will register a webhook on the one you pick. Nothing is read until it does.",
          empty: `No ${resourceLabel} on this account can be connected. InsideMap needs admin rights on it to register a webhook.`,
          success: "InsideMap registered the webhook. Events will appear as they arrive.",
        };

  async function choose(resource: string) {
    if (select.isPending || !integrationId) return;
    setFailure(null);

    try {
      await select.mutateAsync({ id: integrationId, resource });
      toast.success(`Connected to ${resource}`, {
        description: pickerCopy.success,
      });
      onOpenChange(false);
    } catch (caught) {
      setFailure(
        caught instanceof ApiError
          ? (caught.detail ?? caught.message)
          : `That ${resourceLabel} could not be connected.`,
      );
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (select.isPending) return;
        setFailure(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg overflow-hidden p-0">
        <div className="border-b border-border p-4">
          <DialogTitle>Choose a {resourceLabel}</DialogTitle>
          <DialogDescription className="mt-1">{pickerCopy.description}</DialogDescription>
        </div>

        {error && (
          <div className="p-4">
            <ErrorState error={error} onRetry={() => refetch()} compact />
          </div>
        )}

        {!error && (
          <Command loop>
            <CommandInput placeholder={`Search ${resourceLabel}s…`} />
            <CommandList>
              {isLoading && (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  Asking the provider what you can connect…
                </div>
              )}

              {!isLoading && data?.length === 0 && (
                <CommandEmpty>{pickerCopy.empty}</CommandEmpty>
              )}

              {!isLoading && (data?.length ?? 0) > 0 && (
                <CommandEmpty>Nothing matched.</CommandEmpty>
              )}

              {data?.map((resource) => (
                <CommandItem
                  key={resource.id}
                  value={resource.id}
                  disabled={select.isPending}
                  onSelect={() => void choose(resource.id)}
                >
                  {resource.private ? (
                    <Lock className="size-3 shrink-0 text-faint-foreground" />
                  ) : (
                    <span aria-hidden className="size-2 shrink-0 rounded-full bg-border-strong" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{resource.label}</span>
                    {resource.description && (
                      <span className="block truncate text-2xs text-faint-foreground">
                        {resource.description}
                      </span>
                    )}
                  </span>
                  {resource.private && (
                    <Badge variant="outline" className="shrink-0">
                      Private
                    </Badge>
                  )}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        )}

        {(failure || select.isPending) && (
          <div className="border-t border-border p-4">
            {select.isPending && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                Registering the webhook…
              </p>
            )}
            {failure && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{failure}</span>
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
