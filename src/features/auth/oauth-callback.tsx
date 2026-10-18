"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Loader2 } from "lucide-react";

import {
  BackupCodesPanel,
  MfaCodeField,
  MfaFailure,
  MfaSubmitButton,
  TotpSecret,
} from "@/features/auth/mfa-challenge";
import {
  beginLoginMfaEnrolment,
  confirmLoginMfaEnrolment,
  establishSession,
  verifyMfa,
} from "@/lib/api/auth.api";
import { ApiError } from "@/lib/api/client";
import { safeRedirect } from "@/lib/auth/session";

/**
 * The last step of an OAuth sign-in.
 *
 * The API sends the browser here with either a session or an MFA challenge in
 * the URL fragment. Three things have to happen, in this order:
 *
 *   1. read it — a fragment is only ever available to script, never sent to a
 *      server, which is why the API puts it there instead of in a query string;
 *   2. hand a session to `/api/auth/session`, or keep the MFA token in memory
 *      for the challenge form;
 *   3. wipe it from the address bar before navigating anywhere.
 *
 * Step 3 is not cosmetic. Until it runs, secrets sit in `location.hash`,
 * which survives a bookmark, a shared link and the browser's own history.
 */

type Phase =
  | { kind: "working" }
  | { kind: "verify"; mfaToken: string; next: string }
  | { kind: "enroll"; mfaToken: string; secret: string; otpauthUrl: string; next: string }
  | { kind: "backup"; codes: string[]; next: string }
  | { kind: "failed"; message: string; detail?: string };

export function OAuthCallback() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; detail?: string } | null>(null);

  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const next = safeRedirect(fragment.get("next"));
    const mfaToken = fragment.get("mfa_token");
    const mfaStatus = fragment.get("mfa_status");
    const accessToken = fragment.get("access_token");
    const refreshToken = fragment.get("refresh_token");
    const expiresIn = Number(fragment.get("expires_in"));

    window.history.replaceState(null, "", window.location.pathname);

    if (mfaToken && mfaStatus === "mfa_required") {
      setPhase({ kind: "verify", mfaToken, next });
      return;
    }

    if (mfaToken && mfaStatus === "mfa_enrollment_required") {
      void (async () => {
        try {
          const enrolment = await beginLoginMfaEnrolment(mfaToken);
          setPhase({
            kind: "enroll",
            mfaToken,
            secret: enrolment.secret,
            otpauthUrl: enrolment.otpauthUrl,
            next,
          });
        } catch (error) {
          setPhase({
            kind: "failed",
            message: "That sign-in could not start MFA enrolment.",
            detail: error instanceof Error ? error.message : undefined,
          });
        }
      })();
      return;
    }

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

  function enter(next: string) {
    router.replace(next);
    router.refresh();
  }

  if (phase.kind === "backup") {
    return <BackupCodesPanel codes={phase.codes} onContinue={() => enter(phase.next)} />;
  }

  if (phase.kind === "verify") {
    return (
      <form
        className="space-y-5"
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          setPending(true);
          setFailure(null);
          try {
            await verifyMfa({ mfaToken: phase.mfaToken, code });
            enter(phase.next);
          } catch (error) {
            setFailure(
              error instanceof ApiError
                ? { message: error.message, detail: error.detail }
                : { message: "The verification code is not valid." },
            );
          } finally {
            setPending(false);
          }
        }}
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          This account has a second factor. Enter the code from your authenticator.
        </p>
        <MfaCodeField value={code} onChange={setCode} />
        {failure && <MfaFailure failure={failure} />}
        <MfaSubmitButton pending={pending} label="Verify and sign in" />
      </form>
    );
  }

  if (phase.kind === "enroll") {
    return (
      <form
        className="space-y-5"
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          setPending(true);
          setFailure(null);
          try {
            const result = await confirmLoginMfaEnrolment({ mfaToken: phase.mfaToken, code });
            setPhase({ kind: "backup", codes: result.backupCodes, next: phase.next });
          } catch (error) {
            setFailure(
              error instanceof ApiError
                ? { message: error.message, detail: error.detail }
                : { message: "The verification code is not valid." },
            );
          } finally {
            setPending(false);
          }
        }}
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          This organization requires a second factor before you can sign in.
        </p>
        <TotpSecret secret={phase.secret} otpauthUrl={phase.otpauthUrl} />
        <MfaCodeField value={code} onChange={setCode} />
        {failure && <MfaFailure failure={failure} />}
        <MfaSubmitButton pending={pending} label="Confirm and sign in" />
      </form>
    );
  }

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
