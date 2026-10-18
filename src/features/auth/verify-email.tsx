"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";

import { reissueVerificationLink, verifyEmail } from "@/lib/api/auth.api";
import { ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";

/**
 * Redeems a verification token, or explains how to get a new one.
 *
 * Runs once, on mount, and never retries: the token is single-use, so a retry
 * would always fail and would report a spent link as a broken one. A visit
 * without a token is the leftover-session screen — check the inbox, or ask
 * for a new link if a session cookie is still present.
 */
export function VerifyEmail() {
  const params = useSearchParams();
  const token = params.get("token");

  const [state, setState] = useState<"working" | "verified" | "pending" | "failed">(
    token ? "working" : "pending",
  );
  const [detail, setDetail] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const attempted = useRef(false);

  useEffect(() => {
    if (!token || attempted.current) return;
    attempted.current = true;

    void (async () => {
      try {
        await verifyEmail(token);
        setState("verified");
      } catch (error) {
        setState("failed");
        setDetail(
          error instanceof ApiError
            ? (error.detail ?? error.message)
            : "The console could not reach the verification service.",
        );
      }
    })();
  }, [token]);

  async function resend() {
    setResending(true);
    setDetail(null);
    try {
      await reissueVerificationLink();
      setResent(true);
    } catch (error) {
      setDetail(
        error instanceof ApiError
          ? (error.detail ?? error.message)
          : "The console could not reach the verification service.",
      );
    } finally {
      setResending(false);
    }
  }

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
      <div className="space-y-3">
        <CheckCircle2 className="mx-auto size-6 text-ok" />
        <p className="text-xs font-medium">Your email address is confirmed.</p>
        <p className="text-2xs text-muted-foreground">Sign in to open your console.</p>
        <Button asChild size="lg" className="w-full">
          <Link href="/login">Sign in</Link>
        </Button>
      </div>
    );
  }

  if (state === "pending") {
    return (
      <div className="space-y-3">
        <p className="text-xs font-medium">Check your inbox.</p>
        <p className="text-2xs text-muted-foreground">
          Open the confirmation link we sent. If you did not get it, ask for a
          new one from a leftover session, or sign in again to trigger another.
        </p>
        {resent && <p className="text-2xs text-ok">A new message is on its way.</p>}
        {detail && <p className="text-2xs text-critical">{detail}</p>}
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={resending || resent}
          onClick={() => void resend()}
        >
          {resending ? <Loader2 className="animate-spin" /> : null}
          {resending ? "Sending…" : resent ? "Sent" : "Send a new link"}
        </Button>
        <p className="text-2xs text-muted-foreground">
          No leftover session?{" "}
          <Link href="/login" className="underline hover:text-primary">
            Sign in
          </Link>{" "}
          to receive a new one.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <AlertTriangle className="mx-auto size-6 text-critical" />
      <p className="text-xs font-medium">This link did not work.</p>
      <p className="text-2xs text-muted-foreground">
        {detail ?? "Links expire and can be used once."} Sign in to receive a new one.
      </p>
    </div>
  );
}
