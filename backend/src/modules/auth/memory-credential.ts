import { Logger, type INestApplication } from "@nestjs/common";

import { ApiKeyService } from "./api-key.service";
import { MemoryApiKeyRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryProcessConfigRepository } from "../../infrastructure/memory/memory.adapters";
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
export function seedMemoryCredential(
  app: INestApplication,
  config: AppConfigService,
): void {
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

  // stderr, so a pipe consuming stdout does not swallow the one thing the
  // operator needs from this line.
  new Logger("Bootstrap").warn(
    `Memory driver: issued a development API key for ${organizationId} — ${issued.plaintext}`,
  );
}
