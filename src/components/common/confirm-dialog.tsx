"use client";

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import { ApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

/**
 * Confirmation for an action with consequences.
 *
 * Three properties matter here, and each exists because of a way this goes
 * wrong without it:
 *
 *   - the dialog stays open while the request is in flight and closes only on
 *     success, so a failure is read next to the thing it failed on rather than
 *     as a toast over a screen that already looks changed;
 *   - the confirm button is disabled while pending, because a double click on a
 *     destructive action is a second destructive action;
 *   - the consequence is spelled out, not implied. "Are you sure?" tells nobody
 *     anything; "they lose access immediately and every session is signed out"
 *     is a decision somebody can actually make.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  consequence,
  confirmLabel,
  destructive = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** What will happen, in plain words. Not "are you sure". */
  consequence: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; detail?: string } | null>(null);

  async function confirm() {
    if (pending) return;

    setPending(true);
    setFailure(null);

    try {
      await onConfirm();
      onOpenChange(false);
    } catch (error) {
      // Deliberately not closing. The dialog is where the person is looking,
      // and a failure reported anywhere else reads as "it worked, but".
      setFailure({
        message: error instanceof ApiError ? error.message : "That action could not be completed.",
        detail: error instanceof ApiError ? (error.detail ?? undefined) : undefined,
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A request in flight cannot be cancelled by closing the dialog, and
        // pretending otherwise would leave the person unsure what happened.
        if (pending) return;
        setFailure(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md overflow-hidden p-0">
        <div className="px-5 pb-4 pt-5 pr-12">
          <DialogTitle className="text-balance leading-snug">{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="mt-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
              {consequence}
            </div>
          </DialogDescription>

          {failure && (
            <p
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {failure.message}
                {failure.detail && <span className="mt-0.5 block opacity-80">{failure.detail}</span>}
              </span>
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border bg-surface-sunken px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={destructive ? "destructive" : "default"}
            onClick={confirm}
            disabled={pending}
            className={cn(pending && "cursor-wait")}
          >
            {pending && <Loader2 className="animate-spin" />}
            {pending ? "Working…" : confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
