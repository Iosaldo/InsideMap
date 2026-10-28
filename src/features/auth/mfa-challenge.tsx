"use client";

import { AlertTriangle, Loader2, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyableCode } from "@/components/common/json-viewer";
import { authButtonClass, authFieldClass, authLabelClass } from "@/features/auth/auth-shell";
import { isOtpauthUrl } from "@/lib/safe-url";

interface Failure {
  message: string;
  detail?: string;
}

export function MfaFailure({ failure }: { failure: Failure }) {
  return (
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
  );
}

export function MfaCodeField({
  value,
  onChange,
  id = "mfa-code",
}: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className={authLabelClass}>
        Authenticator code
      </label>
      <Input
        id={id}
        name="otp"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        required
        className={`${authFieldClass} tracking-[0.2em]`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="000000"
        maxLength={14}
      />
      <p className="text-2xs text-muted-foreground">
        Six digits from your authenticator, or an unused backup code.
      </p>
    </div>
  );
}

export function TotpSecret({ secret, otpauthUrl }: { secret: string; otpauthUrl: string }) {
  const grouped = secret.match(/.{1,4}/g)?.join(" ") ?? secret;

  return (
    <div className="space-y-3 rounded-md border border-border bg-surface-sunken px-3 py-3">
      <p className="text-2xs leading-relaxed text-muted-foreground">
        Add this key in your authenticator app. On a phone, the otpauth link
        below opens the app directly.
      </p>
      <CopyableCode value={secret} className="max-w-full font-mono text-xs tracking-wider" />
      <p className="break-all font-mono text-2xs text-faint-foreground">{grouped}</p>
      {isOtpauthUrl(otpauthUrl) && (
        <a href={otpauthUrl} className="text-2xs font-medium text-primary hover:underline">
          Open in authenticator
        </a>
      )}
    </div>
  );
}

export function BackupCodesPanel({
  codes,
  onContinue,
}: {
  codes: string[];
  onContinue: () => void;
}) {
  return (
    <div className="space-y-5">
      <p className="text-sm leading-relaxed text-muted-foreground">
        Save these backup codes somewhere you can reach if the authenticator is
        lost. They will not be shown again.
      </p>
      <ul className="grid grid-cols-2 gap-2 font-mono text-sm">
        {codes.map((code) => (
          <li
            key={code}
            className="rounded-md border border-border bg-surface-sunken px-2.5 py-1.5 text-center"
          >
            {code}
          </li>
        ))}
      </ul>
      <Button type="button" size="lg" className={authButtonClass} onClick={onContinue}>
        <ShieldCheck />
        I have saved these codes
      </Button>
    </div>
  );
}

export function MfaSubmitButton({ pending, label }: { pending: boolean; label: string }) {
  return (
    <Button type="submit" size="lg" className={authButtonClass} disabled={pending}>
      {pending ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
      {pending ? "Checking…" : label}
    </Button>
  );
}
