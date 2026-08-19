"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";

/**
 * Redeems a verification token.
 *
 * Runs once, on mount, and never retries: the token is single-use, so a retry
 * would always fail and would report a spent link as a broken one.
 */
export function VerifyEmail() {
  const params = useSearchParams();
  const token = params.get("token");

  const [state, setState] = useState<"working" | "verified" | "failed">("working");
  const [detail, setDetail] = useState<string | null>(null);
  const attempted = useRef(false);

  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;

    if (!token) {
      setState("failed");
      setDetail("This link is missing its token.");
      return;
    }

    void (async () => {
      try {
        const response = await fetch("/api/auth/verify-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });

        if (response.ok) {
          setState("verified");
          return;
        }

        const body = (await response.json().catch(() => ({}))) as {
          error?: { detail?: string; message?: string };
        };
        setState("failed");
        setDetail(body.error?.detail ?? body.error?.message ?? null);
      } catch {
        setState("failed");
        setDetail("The console could not reach the verification service.");
      }
    })();
  }, [token]);

  if (state === "working") {
    return (
      <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground" role="status">
        <Loader2 className="size-3.5 animate-spin" />
        Confirming your address…
      </p>
    );
  }

  if (state === "verified") {
    return (
      <div className="space-y-1.5">
        <CheckCircle2 className="mx-auto size-6 text-ok" />
        <p className="text-xs font-medium">Your email address is confirmed.</p>
        <p className="text-2xs text-muted-foreground">Nothing else to do — you can close this tab.</p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <AlertTriangle className="mx-auto size-6 text-critical" />
      <p className="text-xs font-medium">This link did not work.</p>
      <p className="text-2xs text-muted-foreground">
        {detail ?? "Links expire and can be used once."} You can issue a new one from your account
        settings.
      </p>
    </div>
  );
}
