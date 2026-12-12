"use client";

import { useState } from "react";

import { CreatedCredentialsPanel } from "@/features/auth/created-credentials";
import { SignUpForm, type CreatedCredentials } from "@/features/auth/sign-up-form";
import type { PaidSelfServePlan } from "@/lib/billing/plan-intent";
import { planById } from "@/lib/plans";

/**
 * Two steps, one page: the form, then the credentials it produced.
 *
 * The handoff is kept in component state and nowhere else. Putting it in a
 * store, a query cache or the URL would mean an unrecoverable secret outliving
 * the moment it is meant to be copied in.
 *
 * `selectedPlan` is the `?plan=` from the public pricing CTA. Signup does not
 * send it to the API — the organization starts on Free. The plan is carried to
 * sign-in and onboarding so checkout can open after the owner is in the console.
 */
export function SignUpFlow({ selectedPlan }: { selectedPlan: PaidSelfServePlan | null }) {
  const [created, setCreated] = useState<CreatedCredentials | null>(null);

  if (created) return <CreatedCredentialsPanel created={created} selectedPlan={selectedPlan} />;

  return (
    <div className="space-y-4">
      {selectedPlan && <SelectedPlanNotice plan={selectedPlan} />}
      <SignUpForm onCreated={setCreated} />
    </div>
  );
}

export function SelectedPlanNotice({ plan }: { plan: PaidSelfServePlan }) {
  const entry = planById(plan);
  return (
    <p
      className="rounded-md border border-border bg-surface-inset px-3 py-2 text-2xs leading-relaxed text-muted-foreground"
      data-testid="selected-plan-notice"
    >
      After you verify and sign in, you can continue to monthly {entry.name} ({entry.monthlyLabel}
      /month). Prices exclude VAT. IVA is calculated at checkout. Until then the workspace stays on
      Free.
    </p>
  );
}
