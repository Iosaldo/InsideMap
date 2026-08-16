import type { AppConfigService } from "../../config/config.service";

/**
 * The access-token signing secret.
 *
 * Required in production — configuration validation refuses to boot without it.
 * Outside production a secret is generated once per process rather than read
 * from a literal in the repository, because a committed development secret is
 * the one that eventually reaches production and signs tokens anybody can forge.
 *
 * Generated once at module load so that the signer and the verifier agree for
 * the life of the process. It does not survive a restart, which means local
 * sessions do not either — the correct trade for a value nobody should be able
 * to predict.
 */
const DEVELOPMENT_SECRET = `dev-only-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

export function resolveAccessSecret(config: AppConfigService): string {
  return config.get("JWT_SECRET") ?? DEVELOPMENT_SECRET;
}
