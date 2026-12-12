"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";

import { useCan } from "@/components/common/can";
import { Button } from "@/components/ui/button";
import { useBilling } from "@/hooks/use-insight-queries";
import * as billingApi from "@/lib/api/billing.api";
import { billingAttention } from "@/lib/billing/attention";
import { isSafeHttpUrl } from "@/lib/safe-url";

/**
 * Payment recovery for the workspace owner.
 *
 * GET /billing requires `billing.manage`, so this is hidden (and not fetched)
 * for everyone else. `past_due` still has write access on this backend — the
 * banner keys off status, not `writeAccess`.
 */
export function BillingStatusBanner() {
  const canManage = useCan("billing.manage");
  const { data } = useBilling({ enabled: canManage });
  const [busy, setBusy] = useState(false);

  if (!canManage || !data) return null;

  const attention = billingAttention(data.subscription.status, data.subscription.writeAccess);
  if (!attention) return null;

  async function openPortal() {
    setBusy(true);
    try {
      const result = await billingApi.openBillingPortal();
      if (!isSafeHttpUrl(result.url)) {
        toast.error("The billing provider returned an unusable URL.");
        return;
      }
      window.location.assign(result.url);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not open the billing portal");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 border-b border-critical-border bg-critical-bg px-4 py-1.5 text-xs text-critical"
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
      <span className="font-medium">{attention.title}.</span>
      <span className="text-critical/80">{attention.body}</span>
      {attention.action === "portal" && data.subscription.billingProvider === "stripe" ? (
        <Button
          size="xs"
          variant="outline"
          className="ml-auto"
          disabled={busy}
          onClick={() => void openPortal()}
        >
          {busy ? "Opening…" : "Update payment"}
        </Button>
      ) : (
        <Button size="xs" variant="outline" className="ml-auto" asChild>
          <Link href="/settings/billing">Open billing</Link>
        </Button>
      )}
    </div>
  );
}
