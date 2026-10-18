"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Github, Loader2, LogIn } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authButtonClass, authFieldClass, authLabelClass } from "@/features/auth/auth-shell";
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
  refreshSession,
  signIn,
  verifyMfa,
} from "@/lib/api/auth.api";
import { ApiError } from "@/lib/api/client";
import { safeRedirect } from "@/lib/auth/session";

/**
 * Sign-in.
 *
 * The form posts to `/api/auth/login`, which is what turns the API's tokens
 * into httpOnly cookies — the browser never holds a token, so nothing here
 * stores one. An MFA challenge token is held in React state for the five
 * minutes it lives; it is not a session.
 *
 * Two things this form deliberately does not do: it does not tell the visitor
 * whether an address is known (the API's answer is uniform and is shown
 * verbatim), and it does not validate the password's shape, because a rule
 * enforced at sign-in leaks what the stored password looks like.
 */

interface Failure {
  message: string;
  detail?: string;
}

type Phase =
  | { kind: "password" }
  | { kind: "verify"; mfaToken: string }
  | { kind: "enroll"; mfaToken: string; secret: string; otpauthUrl: string }
  | { kind: "backup"; codes: string[] }
  | { kind: "check-inbox" };

export function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeRedirect(params.get("next"));
  const canResume = params.get("resume") === "1";
  const oauthFailure = oauthErrorMessage(params.get("oauth_error"));

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [needsOrganization, setNeedsOrganization] = useState(false);
  const [code, setCode] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);
  const [resuming, setResuming] = useState(canResume);
  const [phase, setPhase] = useState<Phase>({ kind: "password" });

  const attempted = useRef(false);

  /**
   * A session whose access token expired but whose refresh token is still good
   * is revived without asking for a password. Runs once — a refresh that fails
   * must land on the form, not retry in a loop.
   */
  useEffect(() => {
    if (!canResume || attempted.current) return;
    attempted.current = true;

    void (async () => {
      try {
        await refreshSession();
        router.replace(next);
        router.refresh();
        return;
      } catch {
        // Fall through to the form; the visitor can still sign in by hand.
      }
      setResuming(false);
    })();
  }, [canResume, next, router]);

  function enter(path: string = next) {
    router.replace(path);
    router.refresh();
  }

  async function submitPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailure(null);

    try {
      const result = await signIn({
        email,
        password,
        organizationId: organizationId.trim() || undefined,
      });

      if (result.status === "email_verification_required") {
        setPhase({ kind: "check-inbox" });
        setPassword("");
        return;
      }

      if (result.status === "mfa_required") {
        setPhase({ kind: "verify", mfaToken: result.mfaToken });
        setPassword("");
        return;
      }

      if (result.status === "mfa_enrollment_required") {
        const enrolment = await beginLoginMfaEnrolment(result.mfaToken);
        setPhase({
          kind: "enroll",
          mfaToken: result.mfaToken,
          secret: enrolment.secret,
          otpauthUrl: enrolment.otpauthUrl,
        });
        setPassword("");
        return;
      }

      enter();
    } catch (error) {
      if (!(error instanceof ApiError)) {
        setFailure({ message: "The console could not reach the sign-in service." });
        return;
      }

      if (error.code === "validation_failed" && /organization/i.test(error.detail ?? "")) {
        setNeedsOrganization(true);
        setFailure({ message: "Choose which organization to sign in to.", detail: error.detail });
        return;
      }

      setFailure({
        message: error.isRateLimited ? "Too many sign-in attempts." : error.message,
        detail: error.isRateLimited ? "Wait a minute before trying again." : error.detail,
      });
    } finally {
      setPending(false);
    }
  }

  async function submitVerify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase.kind !== "verify") return;
    setPending(true);
    setFailure(null);

    try {
      await verifyMfa({ mfaToken: phase.mfaToken, code });
      enter();
    } catch (error) {
      setFailure(toFailure(error, "The verification code is not valid."));
    } finally {
      setPending(false);
    }
  }

  async function submitEnrol(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase.kind !== "enroll") return;
    setPending(true);
    setFailure(null);

    try {
      const result = await confirmLoginMfaEnrolment({ mfaToken: phase.mfaToken, code });
      setPhase({ kind: "backup", codes: result.backupCodes });
    } catch (error) {
      setFailure(toFailure(error, "The verification code is not valid."));
    } finally {
      setPending(false);
    }
  }

  if (resuming) {
    return (
      <p className="flex items-center gap-2.5 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" />
        Resuming your session…
      </p>
    );
  }

  if (phase.kind === "backup") {
    return <BackupCodesPanel codes={phase.codes} onContinue={() => enter()} />;
  }

  if (phase.kind === "check-inbox") {
    return (
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Confirm the address we sent a link to before signing in. Open the
          newest message — signing in here sends a fresh link and retires the
          previous one.
        </p>
        <Button
          type="button"
          size="lg"
          className={authButtonClass}
          onClick={() => {
            setPhase({ kind: "password" });
            setFailure(null);
          }}
        >
          Back to sign in
        </Button>
      </div>
    );
  }

  if (phase.kind === "verify") {
    return (
      <form onSubmit={submitVerify} className="space-y-5" noValidate>
        <p className="text-sm leading-relaxed text-muted-foreground">
          This account has a second factor. Enter the code from your authenticator.
        </p>
        <MfaCodeField value={code} onChange={setCode} />
        {failure && <MfaFailure failure={failure} />}
        <MfaSubmitButton pending={pending} label="Verify and sign in" />
        <button
          type="button"
          className="text-2xs text-muted-foreground hover:text-primary hover:underline"
          onClick={() => {
            setPhase({ kind: "password" });
            setCode("");
            setFailure(null);
          }}
        >
          Back to password
        </button>
      </form>
    );
  }

  if (phase.kind === "enroll") {
    return (
      <form onSubmit={submitEnrol} className="space-y-5" noValidate>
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

  const shownFailure = failure ?? oauthFailure;

  return (
    <form onSubmit={submitPassword} className="space-y-5" noValidate>
      <div className="space-y-2">
        <label htmlFor="email" className={authLabelClass}>
          Work email
        </label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          autoFocus
          className={authFieldClass}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@company.com"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="password" className={authLabelClass}>
            Password
          </label>
          <Link
            href="/forgot-password"
            className="text-2xs text-muted-foreground hover:text-primary hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className={authFieldClass}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>

      {needsOrganization && (
        <div className="space-y-2">
          <label htmlFor="organizationId" className={authLabelClass}>
            Organization
          </label>
          <Input
            id="organizationId"
            name="organizationId"
            className={authFieldClass}
            value={organizationId}
            onChange={(event) => setOrganizationId(event.target.value)}
            placeholder="org_…"
          />
        </div>
      )}

      {shownFailure && (
        <p
          role="alert"
          aria-live="polite"
          className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {shownFailure.message}
            {shownFailure.detail && (
              <span className="mt-0.5 block opacity-80">{shownFailure.detail}</span>
            )}
          </span>
        </p>
      )}

      <Button type="submit" size="lg" className={authButtonClass} disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : <LogIn />}
        {pending ? "Signing in…" : "Sign in"}
      </Button>

      <div className="relative py-1">
        <div aria-hidden className="absolute inset-x-0 top-1/2 border-t border-border" />
        <p className="relative mx-auto w-fit bg-background px-3 text-2xs uppercase tracking-wider text-faint-foreground">
          or
        </p>
      </div>

      <Button asChild variant="outline" size="lg" className={authButtonClass}>
        <a href={`/api/auth/oauth/github?redirectTo=${encodeURIComponent(next)}`}>
          <Github />
          Continue with GitHub
        </a>
      </Button>
      <p className="text-2xs leading-relaxed text-muted-foreground">
        Uses the verified email on the GitHub account. You need an existing InsideMap seat; this
        does not create one.
      </p>
    </form>
  );
}

function toFailure(error: unknown, fallback: string): Failure {
  if (!(error instanceof ApiError)) {
    return { message: "The console could not reach the sign-in service." };
  }
  return {
    message: error.isRateLimited ? "Too many attempts." : error.message || fallback,
    detail: error.isRateLimited ? "Wait a minute before trying again." : error.detail,
  };
}

function oauthErrorMessage(code: string | null): Failure | null {
  switch (code) {
    case "no_account":
      return {
        message: "No InsideMap account matches that GitHub email.",
        detail: "Use email and password, or ask an owner to add you.",
      };
    case "email_not_verified":
      return {
        message: "That GitHub account's email is not verified.",
        detail: "Sign in with your password instead.",
      };
    case "check_inbox":
      return {
        message: "Confirm your email address before signing in with GitHub.",
        detail: "Open the link we sent, then try again.",
      };
    case "provider_declined":
      return { message: "GitHub sign-in was cancelled." };
    case "not_configured":
      return { message: "GitHub sign-in is not configured on this deployment." };
    case "unavailable":
      return { message: "The InsideMap API is not reachable." };
    case "invalid_request":
      return { message: "That sign-in request was not valid. Start again." };
    default:
      return null;
  }
}
