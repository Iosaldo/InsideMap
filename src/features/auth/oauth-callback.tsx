"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Loader2 } from "lucide-react";

import { establishSession } from "@/lib/api/auth.api";
import { safeRedirect } from "@/lib/auth/session";

/**
 * The last step of an OAuth sign-in.
 *
 * The API sends the browser here with the session in the URL fragment. Three
 * things have to happen, in this order:
 *
 *   1. read it — a fragment is only ever available to script, never sent to a
 *      server, which is why the API puts it there instead of in a query string;
 *   2. hand it to `/api/auth/session`, which turns it into httpOnly cookies;
 *   3. wipe it from the address bar before navigating anywhere.
 *
 * Step 3 is not cosmetic. Until it runs, the tokens sit in `location.hash`,
 * which survives a bookmark, a shared link and the browser's own history. It
 * uses `replaceState` rather than assignment so no history entry is left
 * holding them either.
 */

type Phase =
  | { kind: "working" }
  | { kind: "failed"; message: string; detail?: string };

export function OAuthCallback() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "working" });

  // React runs effects twice in development. Exchanging the same tokens twice
  // is harmless but pointless, and the second attempt would run after the
  // fragment has been wiped and fail confusingly.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));

    const accessToken = fragment.get("access_token");
    const refreshToken = fragment.get("refresh_token");
    const expiresIn = Number(fragment.get("expires_in"));
    const next = safeRedirect(fragment.get("next"));

    // Wiped before the network call, not after: the exchange can fail, and the
    // tokens must not still be in the address bar while an error is on screen.
    window.history.replaceState(null, "", window.location.pathname);

    if (!accessToken || !refreshToken || !Number.isFinite(expiresIn)) {
      setPhase({
        kind: "failed",
        message: "That sign-in link was incomplete.",
        detail: "Start again from the sign-in page.",
      });
      return;
    }

    void (async () => {
      try {
        await establishSession({ accessToken, refreshToken, expiresIn });
        router.replace(next);
        router.refresh();
      } catch (error) {
        setPhase({
          kind: "failed",
          message: "That sign-in could not be completed.",
          detail: error instanceof Error ? error.message : undefined,
        });
      }
    })();
  }, [router]);

  if (phase.kind === "failed") {
    return (
      <div className="space-y-5">
        <p
          role="alert"
          className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {phase.message}
            {phase.detail && <span className="mt-0.5 block opacity-80">{phase.detail}</span>}
          </span>
        </p>
        <Link href="/login" className="text-[0.8125rem] font-medium text-primary hover:underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <p className="flex items-center gap-2.5 text-sm text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" />
      Completing sign-in…
    </p>
  );
}
