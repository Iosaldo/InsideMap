"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ArrowRight, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/primitives";

/**
 * The sign-in form.
 *
 * Credentials are posted to this application's own route handler, not to the
 * platform API. That handler holds the resulting tokens in an httpOnly cookie,
 * so nothing this component touches ever holds a credential.
 */
export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        // Relayed as received. The API answers a wrong password and an unknown
        // account identically on purpose, and rewording it here would risk
        // reintroducing the difference.
        setError(body?.error?.message ?? "Email or password is incorrect.");
        return;
      }

      // `refresh()` so the shell re-renders as a server component with the new
      // cookie in scope; `push` alone would navigate with stale server state.
      router.replace(searchParams.get("next") ?? "/dashboard");
      router.refresh();
    } catch {
      setError("The console could not reach the API. Check that it is running.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-7 space-y-3.5">
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical"
        >
          {error}
        </p>
      )}

      <Button type="submit" size="lg" className="w-full" disabled={submitting}>
        {submitting ? <Loader2 className="animate-spin" /> : null}
        Sign in
        {!submitting && <ArrowRight />}
      </Button>

      <p className="pt-1 text-2xs leading-relaxed text-faint-foreground">
        Running the API with the in-memory driver prints an account and password
        at startup. There is no self-service signup: accounts are created by an
        administrator.
      </p>
    </form>
  );
}
