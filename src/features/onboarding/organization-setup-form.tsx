"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ChevronDown, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  onboardingFieldClass,
  onboardingLabelClass,
  onboardingSelectClass,
} from "@/features/onboarding/onboarding-shell";
import { useCurrentUser } from "@/hooks/use-insight-queries";
import { planBillingPath, type PaidSelfServePlan } from "@/lib/billing/plan-intent";
import { planById } from "@/lib/plans";

const DEPARTMENTS = [
  "Operations",
  "Supply Chain",
  "Finance",
  "Customer Success",
  "Sales",
  "IT & Engineering",
];

const REGIONS = ["North America", "Europe (EMEA)", "Latin America", "Asia-Pacific", "Middle East & Africa"];

const OPERATIONAL_AREAS = [
  "Order-to-Cash",
  "Procure-to-Pay",
  "Customer Support",
  "Manufacturing",
  "Logistics & Fulfillment",
  "Financial Close",
];

/**
 * Four fields, three of them pre-selected — the brief's own instruction not to
 * ask unnecessary questions. Company is read-only: it was named at signup, and
 * asking again would just be re-collecting an answer already given.
 *
 * These answers are **not stored yet**. The API has no field for department or
 * operational area, and this screen used to paper over that by writing them to
 * `localStorage` and reporting "Operational map initialised" — a success message
 * for something that had not happened on any server, and which would vanish the
 * moment the person opened the console on another machine.
 *
 * The screen now says so. It is a worse first impression and a truthful one, and
 * it stops being necessary the moment the settings endpoint accepts these
 * fields.
 */
export function OrganizationSetupForm({
  selectedPlan = null,
}: {
  selectedPlan?: PaidSelfServePlan | null;
}) {
  const router = useRouter();
  const { data: user, isLoading } = useCurrentUser();

  const [department, setDepartment] = useState(DEPARTMENTS[0]);
  const [region, setRegion] = useState(REGIONS[0]);
  const [operationalArea, setOperationalArea] = useState(OPERATIONAL_AREAS[0]);
  const [pending, setPending] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);

    // Nothing is persisted, and nothing claims to be. A paid `?plan=` continues
    // to Billing, which starts the monthly Checkout session. Otherwise the
    // console opens on the dashboard.
    router.push(selectedPlan ? planBillingPath(selectedPlan) : "/dashboard");
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-2">
        <label htmlFor="company" className={onboardingLabelClass}>
          Company
        </label>
        <Input
          id="company"
          disabled
          className={onboardingFieldClass}
          value={isLoading ? "Loading…" : user?.organization?.name ?? ""}
        />
        <p className="text-2xs text-faint-foreground">Set when your workspace was created.</p>
      </div>

      <Field label="Department" id="department" hint="Which team will act on what InsideMap finds.">
        <Select id="department" value={department} onChange={setDepartment} options={DEPARTMENTS} />
      </Field>

      <Field label="Region" id="region" hint="Aligns detected events to the right operating hours.">
        <Select id="region" value={region} onChange={setRegion} options={REGIONS} />
      </Field>

      <Field
        label="Operational area"
        id="operationalArea"
        hint="The process family InsideMap should map first."
      >
        <Select
          id="operationalArea"
          value={operationalArea}
          onChange={setOperationalArea}
          options={OPERATIONAL_AREAS}
        />
      </Field>

      {/*
        Stated on the screen rather than only in a comment. A person who fills
        this in and finds it blank tomorrow would reasonably conclude the
        product lost their data; knowing up front that it is not stored yet is
        a smaller disappointment and an honest one.
      */}
      <p className="rounded-md border border-border bg-surface-sunken px-3 py-2.5 text-2xs leading-relaxed text-muted-foreground">
        These answers are not saved yet — InsideMap has no field for them. They
        shape nothing in the console today, and you can change them once
        organisation settings accept them.
      </p>

      {selectedPlan && (
        <p className="rounded-md border border-border px-3 py-2.5 text-2xs leading-relaxed text-muted-foreground">
          Next: monthly {planById(selectedPlan).name} checkout ({planById(selectedPlan).monthlyLabel}
          /month). Prices exclude VAT. IVA is calculated at checkout.
        </p>
      )}

      <Button type="submit" size="lg" className="h-11 w-full text-sm" disabled={pending || isLoading}>
        {pending ? <Loader2 className="animate-spin" /> : null}
        {pending
          ? "Opening…"
          : selectedPlan
            ? `Continue to ${planById(selectedPlan).name}`
            : "Continue to the console"}
        {!pending && <ArrowRight />}
      </Button>
    </form>
  );
}

function Field({
  label,
  id,
  hint,
  children,
}: {
  label: string;
  id: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className={onboardingLabelClass}>
        {label}
      </label>
      {children}
      <p className="text-2xs text-faint-foreground">{hint}</p>
    </div>
  );
}

function Select({
  id,
  value,
  onChange,
  options,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
}) {
  return (
    <div className="relative">
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={onboardingSelectClass}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-faint-foreground" />
    </div>
  );
}
