"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  onboardingFieldClass,
  onboardingLabelClass,
  onboardingSelectClass,
} from "@/features/onboarding/onboarding-shell";
import { useCurrentUser } from "@/hooks/use-insight-queries";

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

/** Where each org's setup answers live until there is a backend field for them. */
function storageKey(organizationId: string) {
  return `insidemap:onboarding:${organizationId}`;
}

/**
 * Four fields, three of them pre-selected — the brief's own instruction not to
 * ask unnecessary questions. Company is read-only: it was named at signup, and
 * asking again would just be re-collecting an answer already given.
 */
export function OrganizationSetupForm() {
  const router = useRouter();
  const { data: user, isLoading } = useCurrentUser();

  const [department, setDepartment] = useState(DEPARTMENTS[0]);
  const [region, setRegion] = useState(REGIONS[0]);
  const [operationalArea, setOperationalArea] = useState(OPERATIONAL_AREAS[0]);
  const [pending, setPending] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);

    if (user?.organizationId && typeof window !== "undefined") {
      window.localStorage.setItem(
        storageKey(user.organizationId),
        JSON.stringify({ department, region, operationalArea, completedAt: Date.now() }),
      );
    }

    toast.success("Operational map initialised", {
      description: `${department} · ${operationalArea} · ${region}`,
    });
    router.push("/dashboard");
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

      <Button type="submit" size="lg" className="h-11 w-full text-sm" disabled={pending || isLoading}>
        {pending ? <Loader2 className="animate-spin" /> : null}
        {pending ? "Setting up…" : "Continue"}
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
