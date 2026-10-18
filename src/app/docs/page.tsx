import type { Metadata } from "next";
import Link from "next/link";

import { MarketingFrame } from "@/components/marketing/marketing-frame";

export const metadata: Metadata = {
  title: "Documentation",
  description: "How to sign in, read your plan, connect a source, and ask for help in InsideMap.",
};

const linkClass = "text-foreground underline-offset-4 hover:underline";

export default function DocsPage() {
  return (
    <MarketingFrame
      kicker="Resources"
      title="Documentation"
      lede="A short guide to what the product does today. There is no public API reference on this page."
      crumb="Documentation"
    >
      <div className="max-w-3xl space-y-10 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="text-lg font-semibold text-foreground">Sign in</h2>
          <p className="mt-3">
            Use the email and password for an existing seat, or{" "}
            <Link href="/login" className={linkClass}>
              sign in
            </Link>
            . A new account confirms its email before the console opens. If the organization
            requires multi-factor authentication, the form asks for that code after the password.
            Signing in with GitHub does not create an account. It uses the verified email on the
            GitHub account, and that email has to match a seat that already exists.
          </p>
        </section>
        <section>
          <h2 className="text-lg font-semibold text-foreground">Plans and billing</h2>
          <p className="mt-3">
            The public catalogue is on{" "}
            <Link href="/pricing" className={linkClass}>
              pricing
            </Link>
            . The organization owner sees the current plan, invoices, and cancellation under
            Settings → Billing. Limits are enforced by the API. Enterprise is a contract, reached
            from{" "}
            <Link href="/sales" className={linkClass}>
              contact sales
            </Link>
            , not a self-serve checkout price.
          </p>
        </section>
        <section>
          <h2 className="text-lg font-semibold text-foreground">Connect a source</h2>
          <p className="mt-3">
            Open Integrations in the console and follow the connector for that vendor. The console
            lists what this deployment can install, including GitHub, Slack, Stripe, Postgres, and
            a generic webhook. Connecting a system sends that system’s events into your
            organization. Webhooks are signed; a missing or stale signature is rejected. A GitHub
            repository uses a separate OAuth app from GitHub sign-in, and the consent screen states
            the grant before you leave the console.
          </p>
        </section>
        <section>
          <h2 className="text-lg font-semibold text-foreground">Get help</h2>
          <p className="mt-3">
            Questions the product can answer are in the{" "}
            <Link href="/support" className={linkClass}>
              help center
            </Link>
            . To write to support, use{" "}
            <Link href="/contact" className={linkClass}>
              contact
            </Link>
            .
          </p>
        </section>
      </div>
    </MarketingFrame>
  );
}
