"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { ResourcePicker } from "./resource-picker";

/**
 * Where the browser lands after authorizing at a provider.
 *
 * The backend redirects here with one query parameter saying what happened, and
 * this picks the flow up mid-stride: on success it opens the resource picker
 * immediately, because an operator who has just granted access is still in the
 * middle of connecting something and dropping them on an unchanged page would
 * read as nothing having happened.
 *
 * A query parameter rather than a fragment, unlike the sign-in round trip: that
 * one carries session tokens, which must never reach a server log. An
 * integration id is not secret.
 */

const REASONS: Record<string, string> = {
  provider_declined: "You declined at the provider, so nothing was connected.",
  exchange_failed: "The provider would not complete the authorization. Try connecting again.",
  invalid_request:
    "That connection link was incomplete or had expired. Start again from the catalogue.",
  unknown_connector: "That connector does not authorize this way.",
  not_configured:
    "This deployment has no credentials for that provider yet. An administrator has to configure them.",
};

export function ConnectReturn() {
  const router = useRouter();
  const params = useSearchParams();
  const [picking, setPicking] = useState<string | null>(null);

  const connected = params.get("connect");
  const failed = params.get("connect_error");

  useEffect(() => {
    if (!connected && !failed) return;

    if (connected) setPicking(connected);
    if (failed) {
      toast.error("Not connected", {
        description: REASONS[failed] ?? "That connection could not be completed.",
      });
    }

    // Cleared immediately so a reload does not reopen the picker or repeat the
    // toast — the parameter has been consumed, and leaving it in the URL would
    // make it a fact about the page rather than about what just happened.
    router.replace("/integrations");
  }, [connected, failed, router]);

  return (
    <ResourcePicker
      integrationId={picking}
      open={picking !== null}
      onOpenChange={(open) => !open && setPicking(null)}
    />
  );
}
