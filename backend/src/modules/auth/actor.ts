import { resolveAccessSecret } from "./access-secret";
import type { AppConfigService } from "../../config/config.service";
import { verifyAccessToken } from "../../domain/identity/tokens";

/**
 * Who is taking this action.
 *
 * An endpoint can be reached by two kinds of caller, and the audit log has to
 * tell them apart:
 *
 *   - a **person**, whose console request carries a session token through the
 *     proxy alongside the service credential;
 *   - a **machine**, holding only an API key.
 *
 * When a session is present it wins, because "Dana acknowledged this" is the
 * record worth keeping. When it is not, the entry names the credential rather
 * than borrowing a person's name — an audit trail that attributes a machine's
 * action to a human is worse than one that admits it was a machine.
 */
export interface Actor {
  userId: string | null;
  email: string;
  name: string;
}

export function actorFrom(
  request: { headers: Record<string, unknown> },
  config: AppConfigService,
  fallbackApiKeyId: string,
): Actor {
  const authorization = request.headers.authorization;

  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    const claims = verifyAccessToken(
      authorization.slice("Bearer ".length).trim(),
      resolveAccessSecret(config),
    );

    if (claims) {
      return { userId: claims.sub, email: claims.email, name: claims.name };
    }
    // A malformed or expired bearer falls through to the credential rather than
    // failing the request: the API key already authenticated it, and refusing
    // here would break machine callers that happen to send a stale header.
  }

  return {
    userId: null,
    email: `api-key:${fallbackApiKeyId}`,
    name: "Service credential",
  };
}
