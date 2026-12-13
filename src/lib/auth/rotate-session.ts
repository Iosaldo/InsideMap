/**
 * Shared refresh rotation for the console's BFF routes.
 *
 * Refresh tokens rotate, and the API treats a second presentation of a spent
 * token as theft: it revokes every session the account holds. A console screen
 * fires several requests at once and *all of them carry the same cookie* — the
 * browser only learns the new one when a response sets it. The proxy and
 * `/api/auth/refresh` must therefore spend a given token at most once per
 * process, or a parallel burst logs the person out of everything.
 *
 * Sharing the promise covers requests that overlap. Keeping a successful
 * result for a short grace period covers the ones that arrive a moment later
 * still holding the old cookie — the more common case, and the one an
 * in-flight-only map misses.
 *
 * What this does not cover: a second server instance, which has its own map.
 * The API keeps a short reuse-grace window on rotation so two instances that
 * spend the same cookie get the same successor. This map is only a
 * same-instance optimisation on top of that.
 *
 * Failures are not cached. A rejected token is forgotten immediately so a
 * later attempt with a genuinely new token is not served the failure. An
 * unreachable API is reported distinctly from a rejected token: treating a
 * network blip as a revoked session would sign the person out of a live
 * account.
 */

export interface RefreshedSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  profile?: unknown;
}

export type RefreshRotation =
  | { ok: true; session: RefreshedSession }
  | { ok: false; reason: "rejected" | "unreachable" };

const RETENTION_MS = 60_000;

/** Bounds memory if many sessions rotate at once. */
const MAX_TRACKED_ROTATIONS = 1_000;

interface Rotation {
  result: Promise<RefreshRotation>;
  /** When this entry stops being served and the token must be spent again. */
  expiresAt: number;
}

const rotations = new Map<string, Rotation>();

export function rotateRefreshToken(apiUrl: string, refreshToken: string): Promise<RefreshRotation> {
  const now = Date.now();
  const existing = rotations.get(refreshToken);
  if (existing && existing.expiresAt > now) return existing.result;

  const result = (async (): Promise<RefreshRotation> => {
    try {
      const response = await fetch(`${apiUrl}/auth/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        cache: "no-store",
      });

      if (!response.ok) {
        rotations.delete(refreshToken);
        return { ok: false, reason: "rejected" };
      }

      const body = (await response.json()) as { data?: Partial<RefreshedSession> };
      const session = body.data;
      if (
        typeof session?.accessToken !== "string" ||
        session.accessToken.length === 0 ||
        typeof session.refreshToken !== "string" ||
        session.refreshToken.length === 0 ||
        typeof session.expiresIn !== "number" ||
        !Number.isFinite(session.expiresIn) ||
        session.expiresIn <= 0
      ) {
        rotations.delete(refreshToken);
        return { ok: false, reason: "rejected" };
      }

      return {
        ok: true,
        session: {
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          expiresIn: session.expiresIn,
          profile: session.profile,
        },
      };
    } catch {
      rotations.delete(refreshToken);
      return { ok: false, reason: "unreachable" };
    }
  })();

  prune(now);
  rotations.set(refreshToken, { result, expiresAt: now + RETENTION_MS });
  return result;
}

function prune(now: number): void {
  for (const [token, rotation] of rotations) {
    if (rotation.expiresAt <= now) rotations.delete(token);
  }

  // Still oversized after dropping the expired: evict oldest-first. Map
  // preserves insertion order, so the first key is the least recent.
  while (rotations.size >= MAX_TRACKED_ROTATIONS) {
    const oldest = rotations.keys().next();
    if (oldest.done) break;
    rotations.delete(oldest.value);
  }
}
