import type { Metadata } from "next";

import { OnboardingShell } from "@/features/onboarding/onboarding-shell";
import { OrganizationSetupForm } from "@/features/onboarding/organization-setup-form";

export const metadata: Metadata = {
  title: "Set up your organisation",
  description: "Define the department, region and operational area InsideMap should map first.",
};

export default function OrganizationSetupPage() {
  return (
    <OnboardingShell
      step={1}
      title="Let's build your operational map."
      subtitle="A few details so InsideMap knows which part of the organisation to map first. You can add more later."
    >
      <OrganizationSetupForm />
    </OnboardingShell>
  );
}
