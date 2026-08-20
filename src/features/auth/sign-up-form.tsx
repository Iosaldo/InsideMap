"use client";

import { useState } from "react";
import { AlertTriangle, ArrowRight, Loader2, UserPlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authButtonClass, authFieldClass, authLabelClass } from "@/features/auth/auth-shell";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/session";

/**
 * Registration.
 *
 * Creates the organization and its owner in one submit, and the person lands in
 * their console signed in — the API issues a session with the account, so there
 * is no second form asking for the password they just chose.
 *
 * The credentials that come back exist exactly once. They are handed to the
 * caller through `onCreated` rather than rendered here, because what to do with
 * a secret that cannot be recovered is a decision for the page, not the form.
 */

export interface CreatedCredentials {
  organizationName: string;
  apiKey: { prefix: string; plaintext: string };
  webhookSecret: string;
  emailVerification: { token: string; expiresAt: number };
}

interface Failure {
  message: string;
  detail?: string;
  /** Set when the API says the address is already registered. */
  suggestSignIn?: boolean;
}

export function SignUpForm({ onCreated }: { onCreated: (created: CreatedCredentials) => void }) {
  const [organizationName, setOrganizationName] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);

  const passwordTooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailure(null);

    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationName, name, email, password }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        data?: CreatedCredentials & { organization?: { name?: string } };
        error?: { code?: string; message?: string; detail?: string };
      };

      if (response.ok && body.data) {
        onCreated({
          organizationName: body.data.organization?.name ?? organizationName,
          apiKey: body.data.apiKey,
          webhookSecret: body.data.webhookSecret,
          emailVerification: body.data.emailVerification,
        });

        /**
         * Deliberately no `router.refresh()` here.
         *
         * Signup sets the session cookies, and the middleware sends a signed-in
         * visitor away from this page — so re-rendering it would redirect to the
         * console and take the API key, which exists exactly once, with it. The
         * credentials panel is client-side and needs no server round trip; the
         * person leaves by clicking Continue, once they have copied what they
         * need.
         */
        return;
      }

      setFailure({
        message: body.error?.message ?? "The account could not be created.",
        detail: body.error?.detail,
        suggestSignIn: body.error?.code === "email_taken",
      });
    } catch {
      setFailure({ message: "The console could not reach the sign-up service." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <div className="space-y-2">
        <label htmlFor="organizationName" className={authLabelClass}>
          Organization
        </label>
        <Input
          id="organizationName"
          name="organizationName"
          required
          autoFocus
          className={authFieldClass}
          value={organizationName}
          onChange={(event) => setOrganizationName(event.target.value)}
          placeholder="Northwind Traders"
        />
        <p className="text-2xs text-faint-foreground">
          Becomes your workspace. You will be its owner.
        </p>
      </div>

      <div className="space-y-2">
        <label htmlFor="name" className={authLabelClass}>
          Your name
        </label>
        <Input
          id="name"
          name="name"
          autoComplete="name"
          required
          className={authFieldClass}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>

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
          className={authFieldClass}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@company.com"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="password" className={authLabelClass}>
          Password
        </label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          className={authFieldClass}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-describedby="password-hint"
        />
        {/* Stated up front rather than after a rejected submit. */}
        <p
          id="password-hint"
          className={passwordTooShort ? "text-2xs text-critical" : "text-2xs text-faint-foreground"}
        >
          At least {MIN_PASSWORD_LENGTH} characters.
        </p>
      </div>

      {failure && (
        <p
          role="alert"
          aria-live="polite"
          className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {failure.message}
            {failure.detail && <span className="mt-0.5 block opacity-80">{failure.detail}</span>}
            {failure.suggestSignIn && (
              <a href="/login" className="mt-1 flex items-center gap-1 font-medium underline">
                Sign in instead
                <ArrowRight className="size-3" />
              </a>
            )}
          </span>
        </p>
      )}

      <Button type="submit" size="lg" className={authButtonClass} disabled={pending || passwordTooShort}>
        {pending ? <Loader2 className="animate-spin" /> : <UserPlus />}
        {pending ? "Creating your workspace…" : "Create account"}
      </Button>
    </form>
  );
}
