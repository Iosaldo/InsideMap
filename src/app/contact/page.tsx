import type { Metadata } from "next";
import { Suspense } from "react";

import { ContactForm } from "@/components/contact/contact-form";
import { MarketingFrame } from "@/components/marketing/marketing-frame";
import { PlaceholderText } from "@/components/legal/placeholder-text";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: "Contact",
  description: "Support, privacy, and commercial contacts for InsideMap.",
};

const CHANNELS = [
  { label: "Support", value: SITE.emails.support },
  { label: "Privacy", value: SITE.emails.privacy },
  { label: "Commercial", value: SITE.emails.sales },
  { label: "Security", value: SITE.emails.security },
];

export default function ContactPage() {
  return (
    <MarketingFrame
      kicker="Contact"
      title="Contact"
      lede="Write to the channel that matches the request. Addresses below are placeholders until they are set in the site configuration."
      crumb="Contact"
    >
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <ul className="space-y-4">
          {CHANNELS.map((channel) => (
            <li key={channel.label} className="rounded-lg border border-border p-4">
              <p className="text-xs text-muted-foreground">{channel.label}</p>
              <p className="mt-1 text-sm">
                <PlaceholderText text={channel.value} />
              </p>
            </li>
          ))}
        </ul>
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading the form…</p>}>
          <ContactForm />
        </Suspense>
      </div>
    </MarketingFrame>
  );
}
