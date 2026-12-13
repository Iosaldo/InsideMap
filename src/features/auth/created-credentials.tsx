"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Copy, KeyRound, MailCheck, Webhook } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CreatedCredentials } from "@/features/auth/sign-up-form";
import { loginWithPlanNext, type PaidSelfServePlan } from "@/lib/billing/plan-intent";

/**
 * The one moment these values exist.
 *
 * The API stores a digest of the key and never serves it again, so this screen
 * is the only chance to keep it. It therefore does not auto-advance: a redirect
 * that discards an unrecoverable secret to save a click is a bad trade. There
 * is no session yet — Continue goes to sign-in, after the address is verified.
 *
 * The verification message is emailed. A token on this screen would be a token
 * anyone who can complete signup could read.
 */
export function CreatedCredentialsPanel({
  created,
  selectedPlan,
}: {
  created: CreatedCredentials;
  selectedPlan: PaidSelfServePlan | null;
}) {
  const router = useRouter();

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-ok-border bg-ok-bg px-3 py-2.5">
        <p className="text-xs font-medium text-ok">{created.organizationName} is ready.</p>
        <p className="mt-0.5 text-2xs text-muted-foreground">
          Keep the two secrets below — they are shown once and cannot be recovered.
          Confirm your email, then sign in as the owner.
        </p>
      </div>

      <Secret
        icon={<KeyRound className="size-3.5" />}
        label="API key"
        hint="Authenticates event ingestion. Store it in your collector's configuration."
        value={created.apiKey.plaintext}
      />

      <Secret
        icon={<Webhook className="size-3.5" />}
        label="Webhook signing secret"
        hint="Verifies deliveries from providers like Stripe and GitHub."
        value={created.webhookSecret}
      />

      <div className="rounded-md border border-border bg-surface-inset p-2.5">
        <div className="flex items-center gap-1.5 text-2xs font-medium">
          <MailCheck className="size-3.5" />
          Email verification
        </div>
        <p className="mt-1.5 text-2xs text-muted-foreground">
          {created.emailVerification.delivered
            ? "A confirmation message is on its way. Open the link in that message to verify your address."
            : "No mail service is configured on this deployment, so nothing was sent. You can reissue a link from settings once mail is wired up."}
        </p>
      </div>

      <Button
        size="lg"
        className="w-full"
        onClick={() => {
          router.replace(selectedPlan ? loginWithPlanNext(selectedPlan) : "/login");
          router.refresh();
        }}
      >
        Continue to sign in
        <ArrowRight />
      </Button>
    </div>
  );
}

function Secret({
  icon,
  label,
  hint,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  hint: string;
  value: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the value is on screen and selectable,
      // so there is nothing to recover from and nothing worth alarming about.
    }
  }

  return (
    <div className="rounded-md border border-border bg-surface-inset p-2.5">
      <div className="flex items-center gap-1.5 text-2xs font-medium">
        {icon}
        {label}
      </div>
      <div className="mt-1.5 flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all font-mono text-2xs text-muted-foreground">
          {value}
        </code>
        <Button variant="ghost" size="icon-xs" onClick={copy} aria-label={`Copy ${label}`}>
          {copied ? <Check className="text-ok" /> : <Copy />}
        </Button>
      </div>
      <p className="mt-1.5 text-2xs text-faint-foreground">{hint}</p>
    </div>
  );
}
