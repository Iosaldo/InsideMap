import { Logger, type INestApplication } from "@nestjs/common";

import { ApiKeyService } from "./api-key.service";
import {
  MemoryApiKeyRepository,
  MemoryProcessConfigRepository,
  MemoryUserRepository,
} from "../../infrastructure/memory/memory.adapters";
import { hashPassword } from "../../domain/identity/password";
import type { AppConfigService } from "../../config/config.service";

/**
 * A credential for the in-memory driver.
 *
 * The seed script writes to Postgres, so running with `PERSISTENCE_DRIVER=memory`
 * left the API with no key in it — every request 401s and the "no Docker, no
 * database, no Redis" quick start cannot make a single authenticated call.
 *
 * This issues one at boot and prints it. It is confined to the memory driver,
 * which by definition loses everything on restart, so there is no possibility of
 * a self-issued credential surviving into a real deployment. It refuses to run
 * in production regardless, because a guard that depends on nobody
 * misconfiguring anything is not a guard.
 */
export async function seedMemoryCredential(
  app: INestApplication,
  config: AppConfigService,
): Promise<void> {
  if (config.get("PERSISTENCE_DRIVER") !== "memory") return;
  if (config.isProduction) return;

  const apiKeys = app.get(ApiKeyService);
  const repository = app.get(MemoryApiKeyRepository);
  const processes = app.get(MemoryProcessConfigRepository);

  const issued = apiKeys.issue();
  const organizationId = "org_local";

  repository.seed({
    id: "key_local",
    organizationId,
    name: "local memory driver",
    prefix: issued.prefix,
    hash: issued.hash,
    scopes: ["events:write", "events:read", "signals:read", "signals:write", "processes:read"],
    createdAt: Date.now(),
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    webhookSecret: "whsec_local_development_secret",
  });

  // One configured process, so the descriptors a process carries — owner,
  // domain, SLA target — are visible rather than every process reading
  // "Unassigned" and having no SLA to be measured against.
  processes.seed({
    id: "pcfg_checkout",
    organizationId,
    scopeKey: "process:checkout",
    slug: "checkout",
    displayName: "Checkout",
    domain: "Revenue",
    owner: "Unassigned",
    ownerTeam: "Payments",
    description: "Order capture through settlement.",
    businessImpact: 0.9,
    slaTargetMs: 800,
    costPerFailure: null,
    currency: "EUR",
  });

  // A person, so the console's session flow has something to sign in as. The
  // password is printed rather than fixed in the source: a committed development
  // password is the one that eventually exists in a real deployment.
  const users = app.get(MemoryUserRepository);
  const password = `dev-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;

  users.seedUser({
    id: "usr_local",
    email: "operator@example.com",
    name: "Local Operator",
    passwordHash: await hashPassword(password),
    mfaEnabled: false,
    createdAt: Date.now(),
    lastActiveAt: null,
    disabledAt: null,
  });

  users.seedMembership({
    id: "mem_local",
    userId: "usr_local",
    organizationId,
    // Owner, because the memory driver exists to explore every surface — and a
    // role that cannot reach half of them would make that harder for no gain in
    // a store that is discarded on restart.
    role: "owner",
    team: "Platform",
    status: "active",
    joinedAt: Date.now(),
  });

  const logger = new Logger("Bootstrap");
  logger.warn(
    `Memory driver: issued a development API key for ${organizationId} — ${issued.plaintext}`,
  );
  logger.warn(`Memory driver: sign in as operator@example.com with password ${password}`);
}
