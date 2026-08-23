"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, KeyRound, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authButtonClass, authFieldClass, authLabelClass } from "@/features/auth/auth-shell";
import { resetPassword } from "@/lib/api/auth.api";
import { ApiError } from "@/lib/api/client";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/session";

/**
 * Setting a new password from a reset link.
 *
 * The token arrives in the query string when the person followed a link, and is
 * typed by hand when the deployment has no email provider and they copied it
 * from the previous screen. Both are supported; neither is stored.
 *
 * Redeeming this revokes every session the account holds, so the screen says so
 * before submitting rather than surprising someone whose other tab goes dead.
 */

type State =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "done" }
  | { kind: "failed"; message: string; detail?: string };

export function ResetPasswordForm() {
  const router = useRouter();
  const params = useSearchParams();

  const [token, setToken] = useState(params.get("token") ?? "");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const mismatched = confirmation.length > 0 && confirmation !== password;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind === "submitting") return;

    // Checked here so the person is told immediately rather than after a round
    // trip. The API enforces the same floor; this is convenience, not the rule.
    if (password.length < MIN_PASSWORD_LENGTH || password !== confirmation) return;

    setState({ kind: "submitting" });

    try {
      await resetPassword(token, password);
      setState({ kind: "done" });
    } catch (error) {
      setState({
        kind: "failed",
        message:
          error instanceof ApiError ? error.message : "Your password could not be changed.",
        detail: error instanceof ApiError ? error.detail : undefined,
      });
    }
  }

  if (state.kind === "done") {
    return (
      <div className="space-y-5">
        <p className="flex items-start gap-2 rounded-md border border-ok-border bg-ok-bg px-3 py-2.5 text-[0.8125rem] text-ok">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Your password has been changed.
            <span className="mt-0.5 block opacity-80">
              Every session for this account was signed out, including any you did not recognise.
            </span>
          </span>
        </p>
        <Button size="lg" className={authButtonClass} onClick={() => router.push("/login")}>
          Sign in
        </Button>
      </div>
    );
  }

  const blocked = tooShort || mismatched || password.length === 0 || token.trim().length === 0;

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <div className="space-y-2">
        <label htmlFor="token" className={authLabelClass}>
          Reset token
        </label>
        <Input
          id="token"
          name="token"
          required
          autoFocus={token === ""}
          className={authFieldClass}
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="Paste the token from your reset link"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="password" className={authLabelClass}>
          New password
        </label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          autoFocus={token !== ""}
          className={authFieldClass}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-describedby="password-rule"
          aria-invalid={tooShort}
        />
        <p
          id="password-rule"
          className={tooShort ? "text-2xs text-critical" : "text-2xs text-faint-foreground"}
        >
          At least {MIN_PASSWORD_LENGTH} characters.
        </p>
      </div>

      <div className="space-y-2">
        <label htmlFor="confirmation" className={authLabelClass}>
          Confirm new password
        </label>
        <Input
          id="confirmation"
          name="confirmation"
          type="password"
          autoComplete="new-password"
          required
          className={authFieldClass}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          aria-invalid={mismatched}
        />
        {mismatched && <p className="text-2xs text-critical">These do not match.</p>}
      </div>

      {state.kind === "failed" && (
        <p
          role="alert"
          aria-live="polite"
          className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {state.message}
            {state.detail && <span className="mt-0.5 block opacity-80">{state.detail}</span>}
          </span>
        </p>
      )}

      <p className="text-2xs leading-relaxed text-muted-foreground">
        Setting a new password signs out every session for this account.
      </p>

      <Button
        type="submit"
        size="lg"
        className={authButtonClass}
        disabled={blocked || state.kind === "submitting"}
      >
        {state.kind === "submitting" ? <Loader2 className="animate-spin" /> : <KeyRound />}
        {state.kind === "submitting" ? "Changing…" : "Set new password"}
      </Button>

      <Link href="/login" className="block text-center text-2xs text-muted-foreground hover:text-foreground">
        Back to sign in
      </Link>
    </form>
  );
}
