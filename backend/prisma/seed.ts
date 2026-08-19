import { randomBytes } from "node:crypto";

import { PrismaClient } from "@prisma/client";

import { ApiKeyService } from "../src/modules/auth/api-key.service";
import { PasswordService } from "../src/modules/auth/password.service";
import { UlidGenerator } from "../src/infrastructure/identity";

/**
 * Development seed.
 *
 * Creates one organization with an owner account and an API key, and prints
 * both credentials exactly once — neither plaintext is stored, so this is the
 * only moment they exist. Running the seed again issues a fresh key rather than
 * recovering the old one, which is the correct behaviour and a useful
 * demonstration of it.
 *
 * The owner password is generated, not fixed: a seeded default password is the
 * kind of thing that survives all the way into a deployment nobody meant to
 * expose.
 */

const prisma = new PrismaClient();
const apiKeys = new ApiKeyService();
const passwords = new PasswordService();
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
<<<<<<< HEAD
      domain: "Revenue",
      owner: "Unassigned",
      ownerTeam: "Payments",
      description:
        "Order capture through settlement. Every event whose type begins `checkout.` belongs here.",
=======
      slug: "checkout",
      domain: "Revenue",
      description: "Payment authorization through to order settlement.",
>>>>>>> origin/main
      businessImpact: 0.9,
      slaTargetMs: 800,
      costPerFailure: "12.50",
      currency: "EUR",
    },
  });

  // The owner account. Everything the console does is authorized through a
  // membership, so an organization without one is unreachable from the UI.
  const ownerEmail = process.env.SEED_OWNER_EMAIL ?? "owner@acme.test";
  const ownerPassword = process.env.SEED_OWNER_PASSWORD ?? `iso_${randomBytes(12).toString("base64url")}`;
  const ownerId = ids.generate("usr");

  const owner = await prisma.user.upsert({
    where: { email: ownerEmail.toLowerCase() },
    update: {},
    create: {
      id: ownerId,
      email: ownerEmail.toLowerCase(),
      name: "Acme Owner",
      passwordHash: await passwords.hash(ownerPassword),
      status: "ACTIVE",
      avatarTone: 3,
    },
  });

  await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: organization.id, userId: owner.id } },
    update: { role: "OWNER", status: "ACTIVE" },
    create: {
      id: ids.generate("mem"),
      organizationId: organization.id,
      userId: owner.id,
      role: "OWNER",
      team: "Platform",
      status: "ACTIVE",
      joinedAt: new Date(),
    },
  });

  await prisma.organizationSettings.upsert({
    where: { organizationId: organization.id },
    update: {},
    create: { organizationId: organization.id, timezone: "Europe/Lisbon" },
  });

  // `console.error` writes to stderr, which is not captured by a pipe that is
  // consuming stdout — the credential should be seen, not swallowed.
  console.error(
    [
      "",
      "  InsightOS seeded.",
      "",
      `  Organization    ${organization.name} (${organization.id})`,
      `  Owner email     ${owner.email}`,
      `  Owner password  ${ownerPassword}`,
      `  API key         ${issued.plaintext}`,
      `  Webhook handle  ${issued.prefix}`,
      `  Webhook secret  ${webhookSecret}`,
      "",
      "  The API key and password are shown once and are not recoverable. Store them now.",
      "",
      "  Sign in:",
      `    curl -X POST http://localhost:4000/api/v1/auth/login \\`,
      `      -H "Content-Type: application/json" \\`,
      `      -d '{"email":"${owner.email}","password":"${ownerPassword}"}'`,
      "",
      "  Ingest an event:",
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
