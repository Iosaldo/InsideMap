export interface SupportArticle {
  id: string;
  category: SupportCategoryId;
  question: string;
  answer: string;
}

export const SUPPORT_CATEGORIES = [
  { id: "account", label: "Account and sign-in" },
  { id: "subscriptions", label: "Subscriptions" },
  { id: "payments", label: "Payments" },
  { id: "integrations", label: "Integrations" },
  { id: "connectors", label: "Connectors" },
  { id: "security", label: "Security" },
  { id: "privacy", label: "Privacy" },
  { id: "technical", label: "Technical issues" },
] as const;

export type SupportCategoryId = (typeof SUPPORT_CATEGORIES)[number]["id"];

export const SUPPORT_ACTIONS = [
  {
    id: "help",
    title: "I need help",
    body: "Start with the questions below, or write to support.",
    href: "/contact?topic=support",
  },
  {
    id: "problem",
    title: "Report a problem",
    body: "Something in the product failed or looks wrong.",
    href: "/contact?topic=problem",
  },
  {
    id: "payment",
    title: "Payment problem",
    body: "Checkout, a charge, or an invoice does not look right.",
    href: "/contact?topic=billing",
  },
  {
    id: "access",
    title: "Access problem",
    body: "You cannot sign in, or a page says you lack permission.",
    href: "/contact?topic=access",
  },
  {
    id: "vulnerability",
    title: "Report a vulnerability",
    body: "A security issue. Use the security contact, not a public channel.",
    href: "/security#report",
  },
] as const;

export const SUPPORT_FAQ: SupportArticle[] = [
  {
    id: "sign-in",
    category: "account",
    question: "I cannot sign in.",
    answer:
      "Check the email address, then use “Forgot password” if the password is the problem. A new account has to verify its email before the console opens. If the organization requires multi-factor authentication, the sign-in form asks for that code after the password.",
  },
  {
    id: "owner",
    category: "account",
    question: "Who can change billing and security?",
    answer:
      "The organization owner. Admins do not get the billing.manage permission. If the owner has left, contact support — there is no self-serve transfer published on this page.",
  },
  {
    id: "plans",
    category: "subscriptions",
    question: "Which plan am I on?",
    answer:
      "Owners see the current plan under Settings → Billing. The public catalogue is on the pricing page. Limits are enforced by the API, not by the screen you happen to be looking at.",
  },
  {
    id: "cancel",
    category: "subscriptions",
    question: "How do I cancel?",
    answer:
      "An owner cancels from Settings → Billing. Cancellation is at the end of the current period by default. Data is not deleted just because the subscription stops. The refund rule is not defined yet — see the billing page.",
  },
  {
    id: "charge",
    category: "payments",
    question: "Where is my invoice?",
    answer:
      "When a Stripe subscription exists, invoices are listed for the owner under Settings → Billing. Card data stays with Stripe. If a charge looks wrong, use “Payment problem” so it is not mixed with a general product question.",
  },
  {
    id: "methods",
    category: "payments",
    question: "Which payment methods are accepted?",
    answer:
      "Checkout uses Stripe. The methods on that page are whatever the Stripe account has enabled. A public list is still a placeholder on the billing page.",
  },
  {
    id: "connect",
    category: "integrations",
    question: "How do I connect a system?",
    answer:
      "Open Integrations in the console and follow the connector for that vendor. Webhooks are signed; a missing or stale signature is rejected. Connecting a system sends that system's events into your organization.",
  },
  {
    id: "which",
    category: "connectors",
    question: "Which connectors exist?",
    answer:
      "The console lists the connectors the deployment can install, including GitHub, Slack, Stripe, Postgres, and a generic webhook. Availability on your plan still follows the integration limit for that plan.",
  },
  {
    id: "mfa",
    category: "security",
    question: "How do I turn on multi-factor authentication?",
    answer:
      "From the account security settings, start enrollment and confirm a time-based code from your authenticator app. Until that code is confirmed, the extra factor is not active.",
  },
  {
    id: "vuln",
    category: "security",
    question: "How do I report a vulnerability?",
    answer:
      "Use the security contact on the security page. Do not include another customer's data, and do not test an organization that is not yours.",
  },
  {
    id: "export",
    category: "privacy",
    question: "How do I ask for my data or for deletion?",
    answer:
      "Write to the privacy contact on the privacy policy. The mailbox is still a placeholder until it is replaced in the site configuration. Organization data may need the owner to make the request.",
  },
  {
    id: "down",
    category: "technical",
    question: "The console is failing to load.",
    answer:
      "The status page does not check production, so a failure there will not show up as an outage. Try again from a private window in case a stale session cookie is involved. If it continues, report a problem and include the time and the page URL.",
  },
];
