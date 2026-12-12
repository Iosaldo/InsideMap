import { SITE } from "@/lib/site";

export interface LegalBlock {
  id: string;
  title: string;
  paragraphs: string[];
}

export interface LegalDocument {
  path: string;
  title: string;
  description: string;
  kicker: string;
  updated: string;
  blocks: LegalBlock[];
}

const company = `${SITE.productName} is operated by ${SITE.company.legalName} (${SITE.company.country}). Registered address: ${SITE.company.address}. Tax identifier: ${SITE.company.vatId}.`;

export const PRIVACY: LegalDocument = {
  path: "/privacy",
  title: "Privacy policy",
  kicker: "Privacy",
  description: "How InsideMap describes the personal data it asks for, and the rights people in the EEA can exercise.",
  updated: SITE.policiesUpdated,
  blocks: [
    {
      id: "introduction",
      title: "Introduction",
      paragraphs: [
        `This notice explains how ${SITE.productName} handles personal data when you use the public website, create an account, or use the product. It is written with the EU General Data Protection Regulation (GDPR) and the Portuguese data-protection framework in mind for people in Portugal and the rest of the EEA, and it is also meant to be readable if you are elsewhere.`,
        "It is not a certification, a seal, or a claim that every control below is already finished. Items marked TODO still have to be completed by the operator before this notice is accurate for production.",
      ],
    },
    {
      id: "who-we-are",
      title: "Who we are",
      paragraphs: [
        company,
        `For privacy requests, write to ${SITE.emails.privacy}. Until that address is a real mailbox, do not treat this page as a working request channel.`,
        "TODO: name the controller and, if one is appointed, the data protection officer or EU representative.",
      ],
    },
    {
      id: "data-collected",
      title: "Data we collect",
      paragraphs: [
        "The product is an account for an organization. What follows is the categories the application is built to handle. It is not a dump of every field in the database.",
      ],
    },
    {
      id: "data-you-provide",
      title: "Data you provide",
      paragraphs: [
        "Account details you type in: name, email address, password, and organization name. If you contact us, the message you send and the address you give.",
        "Billing details for a paid plan are collected by the payment processor on its own checkout page, not typed into this website's forms.",
      ],
    },
    {
      id: "data-automatic",
      title: "Data collected automatically",
      paragraphs: [
        "Server logs can include IP address, user agent, time, and the URL requested. Those logs exist to run and protect the service.",
        "The public website does not load analytics or marketing tags until you opt in. See the cookie policy.",
      ],
    },
    {
      id: "account-data",
      title: "Account data",
      paragraphs: [
        "We store the account, the organization it belongs to, role, session identifiers, and security events such as sign-in and password reset. Passwords are stored as a slow hash, not as the password itself. API keys are stored as a digest; the secret is shown once when it is created.",
      ],
    },
    {
      id: "usage-data",
      title: "Usage data",
      paragraphs: [
        "The product stores operational events, signals, and related records that an organization sends in or connects. Those records can include personal data if the organization puts personal data in them. The organization decides what it sends.",
        "Usage counters (seats, events, simulations) are kept so plan limits can be enforced.",
      ],
    },
    {
      id: "technical-data",
      title: "Technical data",
      paragraphs: [
        "Session cookies (`insightos_session`, `insightos_refresh`) keep you signed in. They are httpOnly and are not advertising cookies.",
        "A cookie choice, if you make one, is stored in this browser's local storage under a first-party key. It is not sent to an ad network.",
      ],
    },
    {
      id: "purposes",
      title: "Why we use the data",
      paragraphs: [
        "To create and secure accounts, run the product you asked for, enforce plan limits, bill a paid subscription, answer a support or privacy message, and keep the service reliable.",
        "We do not sell personal data. There is no marketing cookie in use on this site unless you later opt in and a tag is actually added — none is loaded today.",
      ],
    },
    {
      id: "legal-bases",
      title: "Legal bases",
      paragraphs: [
        "Where the GDPR applies, the usual bases are: contract (running the account you created), legitimate interests (securing the service and keeping basic logs), legal obligation (records we are required to keep, once those duties are identified), and consent (optional cookies, and any optional message you send that is not needed to perform the contract).",
        "TODO: map each purpose to a specific legal basis and record the legitimate-interest assessments.",
      ],
    },
    {
      id: "cookies",
      title: "Cookies",
      paragraphs: [
        "Strictly necessary cookies are used to keep a session. Optional cookies stay off until you accept them. Details and the controls are on the cookie policy.",
      ],
    },
    {
      id: "third-parties",
      title: "Third parties",
      paragraphs: [
        `Processors and similar providers: ${SITE.legal.subprocessors}.`,
        "A provider is only a processor for the personal data it actually receives. Do not read this section as a finished list.",
      ],
    },
    {
      id: "payments",
      title: "Payment processors",
      paragraphs: [
        "Paid subscriptions are checked out with Stripe. Stripe receives the billing data needed to take payment and issue invoices. Card numbers are handled by Stripe, not stored by this application.",
        "Stripe's own privacy notice applies to that processing. TODO: link the Stripe Data Processing Agreement once it is signed.",
      ],
    },
    {
      id: "infrastructure",
      title: "Infrastructure",
      paragraphs: [
        `Application hosting and the database are operated with ${SITE.legal.hostingProvider}.`,
        "Email delivery, when configured, uses the mail transport set for the deployment. TODO: name that provider if one is in use.",
      ],
    },
    {
      id: "analytics",
      title: "Analytics",
      paragraphs: [
        "No analytics product is loaded on the public site unless you allow analytics cookies. Today the site does not include an analytics tag at all, so allowing the category does not by itself start a third-party tracker.",
      ],
    },
    {
      id: "storage",
      title: "Where data is stored",
      paragraphs: [
        "Account and product data sit in the database configured for the deployment. TODO: name the region.",
        "Secrets the application encrypts at rest use an application-level cipher for those secrets. That is not a statement that every database column is encrypted, and it is not a certification.",
      ],
    },
    {
      id: "retention",
      title: "How long we keep data",
      paragraphs: [
        "Plan limits in the product cap how long some operational records stay (for example audit retention shown on the pricing page). Those numbers are product limits, not a full retention schedule.",
        `A complete schedule is ${SITE.legal.retentionSchedule}.`,
        "When an organization closes, deletion timing still has to follow that schedule and any duty to keep billing records. TODO: describe the closure process.",
      ],
    },
    {
      id: "security",
      title: "Security",
      paragraphs: [
        "Access to an organization is taken from the signed-in session, not from an organization id typed by the client. Passwords use a slow password hash. Webhook calls are checked with a signature over the raw body.",
        "These are engineering controls, not a promise of a particular certification. The security page describes them in the same terms.",
      ],
    },
    {
      id: "transfers",
      title: "International transfers",
      paragraphs: [
        "If a provider stores or accesses personal data outside the EEA, a transfer tool is required (for example an adequacy decision or standard contractual clauses).",
        "TODO: list transfers, destinations, and the safeguard used for each. Until that list exists, do not assume a transfer assessment has been completed.",
      ],
    },
    {
      id: "rights",
      title: "Your rights",
      paragraphs: [
        "If the GDPR applies to you, you can ask for the following. We may need to confirm you are the account holder, or that the organization admin may act for it. Some operational records belong to the organization, and the organization admin may be the right person to ask first.",
      ],
    },
    {
      id: "access",
      title: "Access",
      paragraphs: ["You can ask for a copy of the personal data we hold about you."],
    },
    {
      id: "rectification",
      title: "Rectification",
      paragraphs: ["You can ask us to correct personal data that is inaccurate. Profile fields you can edit yourself should be changed in the product."],
    },
    {
      id: "erasure",
      title: "Erasure",
      paragraphs: [
        "You can ask us to delete personal data when the GDPR gives you that right. A duty to keep a record (for example a billing record) can limit what is deleted, and we will say so if that applies.",
      ],
    },
    {
      id: "restriction",
      title: "Restriction",
      paragraphs: ["You can ask us to limit processing in the cases the GDPR lists, for example while a correction is checked."],
    },
    {
      id: "portability",
      title: "Portability",
      paragraphs: [
        "Where processing is based on contract or consent and is carried out by automated means, you can ask for the personal data you provided, in a common machine-readable format.",
      ],
    },
    {
      id: "objection",
      title: "Objection",
      paragraphs: [
        "You can object to processing based on legitimate interests. We will stop unless we can show compelling grounds that override your interests, or the processing is needed for a legal claim.",
      ],
    },
    {
      id: "withdraw-consent",
      title: "Withdraw consent",
      paragraphs: [
        "Where we rely on consent, you can withdraw it at any time. Withdrawal does not undo processing that already happened. Cookie choices can be changed from the cookie policy.",
      ],
    },
    {
      id: "privacy-contact",
      title: "Privacy contact",
      paragraphs: [
        `Email ${SITE.emails.privacy}. You can also lodge a complaint with a supervisory authority. In Portugal that is the Comissão Nacional de Proteção de Dados (CNPD). If you live in another EEA country, you can contact your local authority.`,
        "TODO: complaint instructions once a monitored privacy mailbox exists.",
      ],
    },
    {
      id: "changes",
      title: "Changes to this policy",
      paragraphs: [
        "When this notice changes, the date at the top of the page changes with it. If a change materially affects how we use account data, we will also surface it in the product or by email once a working mail channel exists.",
      ],
    },
  ],
};

export const TERMS: LegalDocument = {
  path: "/terms",
  title: "Terms of service",
  kicker: "Terms",
  description: "The rules for using InsideMap. Specific legal terms that are not decided yet are marked TODO.",
  updated: SITE.policiesUpdated,
  blocks: [
    {
      id: "acceptance",
      title: "Acceptance",
      paragraphs: [
        `These terms cover use of ${SITE.productName}. Creating an account, or using the product after the date on this page, means you accept them. If you do not accept them, do not use the product.`,
        "TODO: how a customer organization accepts on behalf of its users (order form, click-wrap, or both).",
      ],
    },
    {
      id: "eligibility",
      title: "Eligibility",
      paragraphs: [
        "You must be able to form a contract in your country. The product is for operating an organization, not for children.",
        "TODO: minimum age and any country restrictions.",
      ],
    },
    {
      id: "account-creation",
      title: "Creating an account",
      paragraphs: [
        "You register with an email address and a password, or with a supported sign-in provider. One person belongs to an organization. The organization owner manages billing and membership.",
      ],
    },
    {
      id: "account-responsibility",
      title: "Account responsibility",
      paragraphs: [
        "You are responsible for the credentials on the account, for inviting people you trust, and for what those people do inside the organization. Tell us if you believe the account is compromised, using the security contact once that mailbox exists.",
      ],
    },
    {
      id: "acceptable-use",
      title: "Acceptable use",
      paragraphs: [
        "Do not break the law with the service, probe or disrupt it, send malware, attempt to read another organization's data, or overload the APIs beyond the plan limits.",
        "We may suspend access that breaks these rules. See suspension below.",
      ],
    },
    {
      id: "user-content",
      title: "Your content",
      paragraphs: [
        "Events, process data, and files you or your connectors submit stay yours to direct. You give us permission to host, process, and display that material only so we can provide the product to your organization.",
        "You are responsible for having the right to send that material, including any personal data in it.",
      ],
    },
    {
      id: "intellectual-property",
      title: "Intellectual property",
      paragraphs: [
        `${SITE.productName}, the software, and the visual design of the product are owned by the operator (${SITE.company.legalName}) or its licensors. These terms do not sell you the software. They let your organization use the hosted service while the subscription (or the free plan) is in effect.`,
      ],
    },
    {
      id: "data-ownership",
      title: "Data ownership",
      paragraphs: [
        "Operational data you submit belongs to your organization. We do not claim ownership of it. We do claim ownership of the product, aggregated and de-identified statistics about how the service runs, and feedback you choose to give about the product.",
        "TODO: export format and what happens to data after the account closes.",
      ],
    },
    {
      id: "subscriptions",
      title: "Subscriptions",
      paragraphs: [
        "Paid plans are listed on the pricing page. The prices shown there are the prices charged. Free is not a paid subscription. Enterprise is a separate conversation, not a self-serve checkout.",
        "Plan limits (seats, events, and the rest) are enforced by the API.",
      ],
    },
    {
      id: "trials",
      title: "Trying the product",
      paragraphs: [
        "There is no paid-plan trial. Organizations that want to try the product use the Free plan listed on the pricing page.",
        `Public trial statement: ${SITE.legal.trialLength}.`,
      ],
    },
    {
      id: "payments",
      title: "Payments",
      paragraphs: [
        `Paid plans are billed monthly in euros through Stripe. Payment methods: ${SITE.legal.paymentMethods}.`,
        "List prices are exclusive of tax. Taxes may be added at checkout. This page does not quote a tax rate. Stripe Tax is not enabled until VAT is registered. TODO: published VAT statement after registration.",
      ],
    },
    {
      id: "renewal",
      title: "Automatic renewal",
      paragraphs: [
        "A paid subscription renews at the end of the monthly billing period until it is canceled. Annual billing is not offered. The renewal uses the payment method stored by Stripe.",
      ],
    },
    {
      id: "cancellation",
      title: "Cancellation",
      paragraphs: [
        "The organization owner can cancel from Settings → Billing. Cancellation is at the end of the current period unless a different choice is made in that flow. Access for the paid plan continues until that period ends, then the organization falls back according to the product rules.",
        "Canceling does not, by itself, delete the organization's data.",
      ],
    },
    {
      id: "refunds",
      title: "Refunds",
      paragraphs: [
        `${SITE.legal.refundPolicy}.`,
        "If you are a consumer in the EU, mandatory consumer rights still apply where they cannot be waived. TODO: a consumer-withdrawal statement once the offer is defined.",
      ],
    },
    {
      id: "suspension",
      title: "Suspension",
      paragraphs: [
        "We may suspend an organization that does not pay, that breaks these terms, or that creates a security risk for others. We will restore access when the cause is fixed, where that is reasonable.",
        "TODO: notice period before suspension, except where delay would cause harm.",
      ],
    },
    {
      id: "termination",
      title: "Closing an account",
      paragraphs: [
        "You may stop using the product and ask to close the organization. We may close an account that stays suspended or that we cannot keep running lawfully.",
        "TODO: how to request closure and how long data remains afterwards.",
      ],
    },
    {
      id: "availability",
      title: "Availability",
      paragraphs: [
        `The service is provided as available. A published uptime commitment is ${SITE.legal.sla}. The status page is a prepared view and is not yet a live feed.`,
      ],
    },
    {
      id: "product-changes",
      title: "Product changes",
      paragraphs: [
        "We will change the product over time: features, limits on the free plan, and connectors. If a change removes something a paying organization relies on, we will say so in the product or by email once mail is configured. Prices already shown for a current period are not changed mid-period.",
      ],
    },
    {
      id: "liability",
      title: "Limitation of liability",
      paragraphs: [
        "TODO: liability cap, excluded damages, and the carve-outs that the law does not allow us to exclude (death, personal injury, fraud, and mandatory consumer rights).",
        "Until that clause is written by counsel, this page does not invent a cap or a waiver.",
      ],
    },
    {
      id: "contact",
      title: "Contact",
      paragraphs: [`Questions about these terms: ${SITE.emails.support}. Sales: ${SITE.emails.sales}.`],
    },
    {
      id: "governing-law",
      title: "Governing law",
      paragraphs: [
        `${SITE.legal.governingLaw}.`,
        "If you are a consumer in the EU, you may also have the protection of mandatory rules in your country of residence. This sentence does not choose a court.",
      ],
    },
    {
      id: "changes",
      title: "Changes to these terms",
      paragraphs: [
        "The date on this page is the date of the current text. Continued use after an updated date means you accept the new text for the period that follows. TODO: how much notice a material change gets.",
      ],
    },
  ],
};

export const COOKIES: LegalDocument = {
  path: "/cookies",
  title: "Cookie policy",
  kicker: "Cookies",
  description: "Which cookies InsideMap uses, and how to change your choice.",
  updated: SITE.policiesUpdated,
  blocks: [
    {
      id: "what",
      title: "What cookies are",
      paragraphs: [
        "Cookies are small pieces of data a site stores in the browser. This site also stores your cookie choice in local storage, which is a similar browser store but not a cookie.",
      ],
    },
    {
      id: "necessary",
      title: "Strictly necessary",
      paragraphs: [
        "`insightos_session` keeps the signed-in session. `insightos_refresh` renews that session and is only sent to API routes. Both are httpOnly, SameSite=Lax, and Secure in production. They are required to stay signed in. The banner cannot switch them off.",
        "The cookie-choice record in local storage (`insidemap.cookie-consent`) remembers what you picked so we do not ask on every page.",
      ],
    },
    {
      id: "functional",
      title: "Functional",
      paragraphs: [
        "Functional cookies would remember preferences that are useful but not required, such as a dismissed hint. None are set today. The category exists so a later preference can wait for a yes.",
      ],
    },
    {
      id: "analytics",
      title: "Analytics",
      paragraphs: [
        "Analytics cookies would measure how the public site is used. No analytics tag is installed. Choosing “analytics” does not contact a third party until a tag is added, and that tag must check this choice first.",
      ],
    },
    {
      id: "marketing",
      title: "Marketing",
      paragraphs: [
        "No marketing or advertising cookies are in use. This category stays off unless you opt in, and even then nothing is loaded today.",
      ],
    },
    {
      id: "manage",
      title: "How to manage cookies",
      paragraphs: [
        "Use the button on this page to open the same choices as the banner. You can also block cookies in the browser. Blocking the session cookies will sign you out.",
      ],
    },
    {
      id: "consent",
      title: "Consent",
      paragraphs: [
        "Optional categories stay off until you accept them. “Reject optional” stores a no. “Accept all” stores a yes for functional, analytics, and marketing. You can change that later. Necessary cookies are not part of the choice.",
      ],
    },
    {
      id: "preferences",
      title: "Change your choice",
      paragraphs: [
        "Open cookie settings on this page. The new choice replaces the previous one. Withdrawal does not undo a request that already happened.",
      ],
    },
  ],
};

export const SECURITY: LegalDocument = {
  path: "/security",
  title: "Security",
  kicker: "Security",
  description: "Security controls that exist in the product, and the ones that are not claimed.",
  updated: SITE.policiesUpdated,
  blocks: [
    {
      id: "application",
      title: "Application security",
      paragraphs: [
        "The API derives the organization from the signed-in credential. A client-supplied organization id is not trusted. Cross-organization reads are answered as not found.",
        `${SITE.productName} does not claim SOC 2, ISO 27001, PCI DSS, or a “GDPR certification.” Those are not asserted here because they are not in place. PCI card data is handled by Stripe, not stored in this application.`,
      ],
    },
    {
      id: "authentication",
      title: "Authentication",
      paragraphs: [
        "Passwords are hashed with scrypt. Sessions use httpOnly cookies. Multi-factor authentication with a time-based one-time code can be turned on for an account. Email verification is required before a new account is fully active.",
        "OAuth sign-in is available for the providers the deployment enables.",
      ],
    },
    {
      id: "access-control",
      title: "Access control",
      paragraphs: [
        "Roles decide what a member can do. Billing and security settings are reserved for the organization owner. API keys are scoped, stored as a digest, and can be revoked.",
      ],
    },
    {
      id: "data-protection",
      title: "Data protection",
      paragraphs: [
        "Webhook payloads are checked against a signature over the raw body and a timestamp, so a replay or a tampered body is rejected. Integration secrets can be encrypted by the application before they are stored.",
        "This is not a statement that every record is encrypted, and it is not an independent audit.",
      ],
    },
    {
      id: "encryption",
      title: "Encryption",
      paragraphs: [
        "Production traffic is served over HTTPS. Session cookies are marked Secure outside local development. Application-level encryption is used for integration secrets the product encrypts.",
        "TODO: state the TLS configuration and the key-management practice.",
      ],
    },
    {
      id: "backups",
      title: "Backups",
      paragraphs: [`Backup and restore: ${SITE.legal.backupPractice}. A backup copy is not claimed until that practice is written down.`],
    },
    {
      id: "monitoring",
      title: "Monitoring",
      paragraphs: [
        "The application logs request failures and security-relevant events such as rejected webhooks. There is no public claim of a staffed security operations center.",
      ],
    },
    {
      id: "incidents",
      title: "Incidents",
      paragraphs: [
        `Incident handling: ${SITE.legal.incidentProcess}.`,
        "If a personal-data breach has to be notified under the GDPR, that duty sits with the controller once one is named. This page does not invent a notification clock.",
      ],
    },
    {
      id: "updates",
      title: "Security updates",
      paragraphs: [
        "Dependencies are reviewed as part of engineering work. There is no separate public vulnerability bulletin yet.",
      ],
    },
    {
      id: "infrastructure",
      title: "Infrastructure",
      paragraphs: [
        `Hosting: ${SITE.legal.hostingProvider}. Network controls, disk encryption, and physical security are the provider's to the extent they apply, and they are not restated here as if they had been audited.`,
      ],
    },
    {
      id: "report",
      title: "Report a vulnerability",
      paragraphs: [
        `Send a report to ${SITE.emails.security}. Please include steps to reproduce and stay available for a follow-up.`,
        "TODO: safe-harbor language and whether a reward exists. Do not test another customer's organization. Do not access data that is not yours.",
      ],
    },
  ],
};

export const LEGAL_DOCUMENTS = [PRIVACY, TERMS, COOKIES, SECURITY] as const;
