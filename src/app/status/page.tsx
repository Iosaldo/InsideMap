import type { Metadata } from "next";

import { MarketingFrame } from "@/components/marketing/marketing-frame";
import { StatusCard } from "@/components/status/status-card";
import { STATUS_SNAPSHOT } from "@/lib/status";

export const metadata: Metadata = {
  title: "Status",
  description: "InsideMap does not publish a live status check. This page lists the services a future feed would cover.",
};

export default function StatusPage() {
  return (
    <MarketingFrame
      kicker="Status"
      title="Service status"
      lede="This page does not check production. Nothing below is a measurement of the API, the website, or the console."
      crumb="Status"
    >
      <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
        The rows name the parts of the service this page is prepared to report on. Each one stays
        “Not monitored” until a live feed replaces this static list.
      </p>
      <div className="mt-8 grid max-w-3xl gap-3">
        {STATUS_SNAPSHOT.services.map((service) => (
          <StatusCard key={service.id} service={service} />
        ))}
      </div>
    </MarketingFrame>
  );
}
