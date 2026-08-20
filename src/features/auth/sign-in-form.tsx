"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, Loader2, LogIn } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authButtonClass, authFieldClass, authLabelClass } from "@/features/auth/auth-shell";
import { safeRedirect } from "@/lib/auth/session";

/**
 * Sign-in.
 *
 * The form posts to `/api/auth/login`, which is what turns the API's tokens
 * into httpOnly cookies — the browser never holds a token, so nothing here
 * stores one.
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

export function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeRedirect(params.get("next"));
  const canResume = params.get("resume") === "1";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [needsOrganization, setNeedsOrganization] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);
  const [resuming, setResuming] = useState(canResume);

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
        const response = await fetch("/api/auth/refresh", { method: "POST" });
        if (response.ok) {
          router.replace(next);
          router.refresh();
          return;
        }
      } catch {
        // Fall through to the form; the visitor can still sign in by hand.
      }
      setResuming(false);
    })();
  }, [canResume, next, router]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailure(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          organizationId: organizationId.trim() || undefined,
        }),
      });

      if (response.ok) {
        router.replace(next);
        router.refresh();
        return;
      }

      const body = (await response.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string; detail?: string };
      };

      // The API asks for an organization when the account belongs to several.
      // That is a prompt, not a failure, so the field appears rather than an
      // error the visitor cannot act on.
      if (body.error?.code === "validation_failed" && /organization/i.test(body.error.detail ?? "")) {
        setNeedsOrganization(true);
        setFailure({ message: "Choose which organization to sign in to.", detail: body.error.detail });
        return;
      }

      setFailure({
        message: body.error?.message ?? "Sign-in failed.",
        detail: body.error?.detail,
      });
    } catch {
      setFailure({ message: "The console could not reach the sign-in service." });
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

      <div className="space-y-2">
        <label htmlFor="password" className={authLabelClass}>
          Password
        </label>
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
          </span>
        </p>
      )}

      <Button type="submit" size="lg" className={authButtonClass} disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : <LogIn />}
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
