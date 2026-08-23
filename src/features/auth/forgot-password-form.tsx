"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Loader2, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyableCode } from "@/components/common/json-viewer";
import { authButtonClass, authFieldClass, authLabelClass } from "@/features/auth/auth-shell";
import { requestPasswordReset, type ForgotPasswordResult } from "@/lib/api/auth.api";
import { ApiError } from "@/lib/api/client";

/**
 * Asking for a reset link.
 *
 * The API answers identically whether or not the address has an account, and
 * this screen keeps that promise: the confirmation below says a link *has been
 * sent if the address is registered*, never that the address exists. Anything
 * more specific would turn the form into a way of checking who is a customer.
 */

type State =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "sent"; result: ForgotPasswordResult }
  | { kind: "failed"; message: string; detail?: string };

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Guards against a double submit landing two requests against the rate limit.
    if (state.kind === "submitting") return;

    setState({ kind: "submitting" });

    try {
      setState({ kind: "sent", result: await requestPasswordReset(email) });
    } catch (error) {
      const failure =
        error instanceof ApiError
          ? {
              message: error.isRateLimited
                ? "Too many requests from this address."
                : error.message,
              detail: error.isRateLimited
                ? "Wait a minute before trying again."
                : error.detail,
            }
          : { message: "The request could not be sent.", detail: undefined };

      setState({ kind: "failed", ...failure });
    }
  }

  if (state.kind === "sent") {
    return (
      <div className="space-y-5">
        <p className="flex items-start gap-2 rounded-md border border-ok-border bg-ok-bg px-3 py-2.5 text-[0.8125rem] text-ok">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
          <span>
            If that address has an account, a reset link is on its way.
            <span className="mt-0.5 block opacity-80">Links expire after an hour.</span>
          </span>
        </p>

        {/*
          No email provider is configured on this deployment, so the API returns
          the token instead of delivering it — the same compromise signup makes
          with its verification link. Showing it is what makes the flow usable;
          hiding it would leave a dead end that looks like it worked.
        */}
        {state.result.token && (
          <div className="space-y-2 rounded-md border border-warn-border bg-warn-bg px-3 py-2.5">
            <p className="text-[0.8125rem] font-medium text-warn">
              Email delivery is not configured on this deployment.
            </p>
            <p className="text-2xs leading-relaxed text-muted-foreground">
              The token is shown here so you can continue. Copy it into the reset form.
            </p>
            <CopyableCode value={state.result.token} />
          </div>
        )}

        <Link
          href={
            state.result.token
              ? `/reset-password?token=${encodeURIComponent(state.result.token)}`
              : "/reset-password"
          }
          className="inline-block text-[0.8125rem] font-medium text-primary hover:underline"
        >
          Continue to set a new password
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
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

      <Button
        type="submit"
        size="lg"
        className={authButtonClass}
        disabled={state.kind === "submitting"}
      >
        {state.kind === "submitting" ? <Loader2 className="animate-spin" /> : <Send />}
        {state.kind === "submitting" ? "Sending…" : "Send reset link"}
      </Button>
    </form>
  );
}
