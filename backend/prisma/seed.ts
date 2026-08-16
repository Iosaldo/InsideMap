import { randomBytes } from "node:crypto";

import { PrismaClient } from "@prisma/client";

import { ApiKeyService } from "../src/modules/auth/api-key.service";
import { UlidGenerator } from "../src/infrastructure/identity";

/**
 * Development seed.
 *
 * Creates one organization with an API key and prints the key exactly once —
 * the plaintext is never stored, so this is the only moment it exists. Running
 * the seed again issues a fresh key rather than recovering the old one, which is
 * the correct behaviour and a useful demonstration of it.
 */

const prisma = new PrismaClient();
const apiKeys = new ApiKeyService();
const ids = new UlidGenerator();

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed a production database");
  }

  const organizationId = ids.generate("org");

  const organization = await prisma.organization.upsert({
    where: { slug: "acme" },
    update: {},
    create: {
      id: organizationId,
      name: "Acme Corporation",
      slug: "acme",
      plan: "ENTERPRISE",
      region: "eu-west-1",
    },
  });

  const issued = apiKeys.issue();
  const webhookSecret = `whsec_${randomBytes(24).toString("base64url")}`;

  await prisma.apiKey.create({
    data: {
      id: ids.generate("key"),
      organizationId: organization.id,
      name: "local development",
      prefix: issued.prefix,
      hash: issued.hash,
      scopes: [
        "events:write",
        "events:read",
        "signals:read",
        "signals:write",
        "processes:read",
      ],
      webhookSecret,
    },
  });

  // Business impact and cost basis are organizational facts the platform cannot
  // observe. Seeding them here shows what a configured process looks like; an
  // unconfigured one reports operational impact with no currency figure.
  await prisma.processConfig.create({
    data: {
      id: ids.generate("pcfg"),
      organizationId: organization.id,
      scopeKey: "process:checkout",
      slug: "checkout",
      displayName: "Checkout",
      domain: "Revenue",
      owner: "Unassigned",
      ownerTeam: "Payments",
      description:
        "Order capture through settlement. Every event whose type begins `checkout.` belongs here.",
      businessImpact: 0.9,
      slaTargetMs: 800,
      costPerFailure: "12.50",
      currency: "EUR",
    },
  });

  // `console.error` writes to stderr, which is not captured by a pipe that is
  // consuming stdout — the credential should be seen, not swallowed.
  console.error(
    [
      "",
      "  InsightOS seeded.",
      "",
      `  Organization    ${organization.name} (${organization.id})`,
      `  API key         ${issued.plaintext}`,
      `  Webhook handle  ${issued.prefix}`,
      `  Webhook secret  ${webhookSecret}`,
      "",
      "  The API key is shown once and is not recoverable. Store it now.",
      "",
      "  Try it:",
      `    curl -X POST http://localhost:4000/api/v1/events \\`,
      `      -H "X-API-Key: ${issued.plaintext}" \\`,
      `      -H "Content-Type: application/json" \\`,
      `      -d '{"source":"checkout-service","eventType":"checkout.payment.completed","timestamp":"${new Date().toISOString()}","outcome":"success","durationMs":210}'`,
      "",
    ].join("\n"),
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
