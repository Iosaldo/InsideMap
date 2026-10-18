import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";

import { OAuthProviderRegistry, type OAuthProfile, type OAuthProvider } from "./providers";
import { AuthService, type LoginResult, type RequestOrigin } from "../auth.service";
import { AppConfigService } from "../../../config/config.service";
import { AppError } from "../../../common/errors/app-error";
import {
  AUDIT_LOG,
  CLOCK,
  ENCRYPTOR,
  FEDERATED_ACCOUNT_REPOSITORY,
  ID_GENERATOR,
  OAUTH_NONCE_STORE,
  USER_REPOSITORY,
  type AuditLog,
  type Clock,
  type Encryptor,
  type FederatedAccountRepository,
  type FederatedProvider,
  type IdGenerator,
  type OAuthNonceStore,
  type UserRepository,
} from "../../../ports";

/**
 * Signing in with Google or GitHub.
 *
 * The whole risk of this flow is in one decision: when an external identity
 * presents an address that already has an InsideMap account, does it get to
 * *be* that account?
 *
 * The answer here is yes only when the provider asserts the address is
 * verified. Anything looser is an account-takeover primitive — anyone able to
 * create a provider account claiming `victim@company.com` would inherit that
 * person's access — and it is the single most common way OAuth is got wrong.
 *
 * A GitHub identity is not a way to join a tenant. It signs in an existing
 * InsideMap account when the provider vouches for the address, same as Google.
 *
 * Two supporting mechanisms:
 *
 *   - `state` is an encrypted, authenticated blob carrying the PKCE verifier,
 *     an expiry, and a nonce. The nonce is reserved at begin and deleted on
 *     the first complete, so the same blob cannot be replayed within its TTL.
 *   - PKCE, so an intercepted authorization code is useless without the
 *     verifier, which never left this process.
 */

/** How long a round trip through the provider may take. */
const STATE_TTL_MS = 10 * 60 * 1000;

interface StatePayload {
  provider: FederatedProvider;
  codeVerifier: string;
  nonce: string;
  issuedAt: number;
  /** Where to send the browser once the exchange succeeds. */
  redirectTo: string;
}

export interface AuthorizationRedirect {
  url: string;
  state: string;
}

export type OAuthOutcome =
  | { kind: "signed-in"; session: LoginResult }
  /**
   * The address matches an existing account but the provider would not vouch
   * for it. The person signs in with their password and links from inside.
   */
  | { kind: "link-refused"; reason: "email_not_verified"; email: string }
  /** No account exists and self-service signup through OAuth is not enabled. */
  | { kind: "no-account"; email: string };

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);

  constructor(
    private readonly registry: OAuthProviderRegistry,
    private readonly auth: AuthService,
    private readonly config: AppConfigService,
    @Inject(FEDERATED_ACCOUNT_REPOSITORY)
    private readonly federated: FederatedAccountRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(OAUTH_NONCE_STORE) private readonly nonces: OAuthNonceStore,
  ) {}

  /** Begins the round trip, returning where to send the browser. */
  async begin(providerName: string, redirectTo: string): Promise<AuthorizationRedirect> {
    const { provider, clientId } = this.enabledProvider(providerName);

    // 32 bytes, base64url — comfortably inside the 43..128 character range PKCE
    // requires, with no padding to strip.
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const nonce = randomBytes(16).toString("base64url");

    if (!(await this.nonces.reserve(nonce, STATE_TTL_MS))) {
      throw AppError.unauthenticated("The sign-in request is not valid. Start again.");
    }

    const state = this.encryptor.encrypt(
      JSON.stringify({
        provider: provider.name,
        codeVerifier,
        nonce,
        issuedAt: this.clock.now(),
        redirectTo: this.safeRedirect(redirectTo),
      } satisfies StatePayload),
    );

    return {
      state,
      url: provider.authorizeUrl({
        clientId,
        redirectUri: this.redirectUri(provider.name),
        state,
        codeChallenge,
      }),
    };
  }

  /**
   * Completes the round trip.
   *
   * Returns an outcome rather than throwing for the two expected refusals, so
   * the controller can redirect the browser somewhere it can explain itself.
   * Genuine faults — a bad state, an unknown provider — still throw.
   */
  async complete(
    providerName: string,
    code: string,
    state: string,
    origin: RequestOrigin,
  ): Promise<{ outcome: OAuthOutcome; redirectTo: string }> {
    const { provider, clientId, clientSecret } = this.enabledProvider(providerName);
    const payload = this.readState(state, provider.name);
    if (!(await this.nonces.consume(payload.nonce))) {
      throw AppError.unauthenticated("The sign-in request is not valid. Start again.");
    }

    let profile: OAuthProfile;
    try {
      profile = await provider.exchange({
        code,
        clientId,
        clientSecret,
        redirectUri: this.redirectUri(provider.name),
        codeVerifier: payload.codeVerifier,
      });
    } catch (error) {
      this.logger.warn({ error, provider: provider.name }, "OAuth exchange failed");
      // The provider's own message may name internal endpoints; the caller gets
      // a uniform refusal.
      throw AppError.unauthenticated("Sign-in with this provider could not be completed.");
    }

    const outcome = await this.resolve(provider.name, profile, origin);
    return { outcome, redirectTo: payload.redirectTo };
  }

  /**
   * Turns a provider profile into a session, or into a refusal.
   *
   * The order matters. An already-linked account is matched on
   * `providerAccountId` before the email is looked at, so a person who changed
   * their address at the provider keeps their account rather than being treated
   * as a stranger.
   */
  private async resolve(
    provider: FederatedProvider,
    profile: OAuthProfile,
    origin: RequestOrigin,
  ): Promise<OAuthOutcome> {
    const now = this.clock.now();

    const existingLink = await this.federated.findByProviderAccount(
      provider,
      profile.providerAccountId,
    );

    if (existingLink) {
      const user = await this.users.findById(existingLink.userId);
      if (!user || user.status !== "active") {
        throw AppError.unauthenticated("This account is not active.");
      }

      await this.federated.touchLastLogin(existingLink.id, now);
      if (profile.emailVerified || existingLink.emailVerified) {
        await this.users.markEmailVerified(user.id, now);
      }
      await this.recordAudit(provider, user.id, profile.email, "success", { path: "existing_link" }, origin, now);

      return { kind: "signed-in", session: await this.auth.issueForUser(user.id, origin) };
    }

    if (profile.email === "") {
      // GitHub returns no address when the person has none verified and none
      // public. There is nothing to match on and nothing to create from.
      await this.recordAudit(provider, null, "", "denied", { reason: "no_email" }, origin, now);
      return { kind: "no-account", email: "" };
    }

    const user = await this.users.findByEmail(profile.email);

    if (!user) {
      // Deliberately not creating one. An organization decides who joins it,
      // and letting anyone with a Google account provision themselves into a
      // tenant would make membership meaningless. Signup remains its own,
      // explicit flow.
      await this.recordAudit(provider, null, profile.email, "denied", { reason: "no_account" }, origin, now);
      return { kind: "no-account", email: profile.email };
    }

    if (!profile.emailVerified) {
      // The takeover case. Anyone can put an address on a provider account;
      // only a provider that verified it may be trusted to link.
      await this.recordAudit(
        provider,
        user.id,
        profile.email,
        "denied",
        { reason: "email_not_verified" },
        origin,
        now,
      );
      return { kind: "link-refused", reason: "email_not_verified", email: profile.email };
    }

    if (user.status !== "active") {
      throw AppError.unauthenticated("This account is not active.");
    }

    await this.federated.link({
      id: this.ids.generate("fed"),
      userId: user.id,
      provider,
      providerAccountId: profile.providerAccountId,
      email: profile.email,
      emailVerified: true,
      createdAt: now,
      lastLoginAt: now,
    });

    await this.recordAudit(provider, user.id, profile.email, "success", { path: "linked" }, origin, now);

    await this.users.markEmailVerified(user.id, now);

    return { kind: "signed-in", session: await this.auth.issueForUser(user.id, origin) };
  }

  /** The provider, and its credentials, or a refusal explaining which is missing. */
  private enabledProvider(name: string): {
    provider: OAuthProvider;
    clientId: string;
    clientSecret: string;
  } {
    const provider = this.registry.get(name);
    if (!provider) throw AppError.notFound("provider");

    const clientId = this.config.get(`${provider.name.toUpperCase()}_CLIENT_ID` as "GOOGLE_CLIENT_ID");
    const clientSecret = this.config.get(
      `${provider.name.toUpperCase()}_CLIENT_SECRET` as "GOOGLE_CLIENT_SECRET",
    );

    // Both halves, or none. An id without a secret fails at the token exchange,
    // after the person has already left for the provider and come back.
    if (!clientId || !clientSecret) {
      throw AppError.dependencyUnavailable(
        `${provider.label} sign-in is not configured on this deployment.`,
      );
    }

    return { provider, clientId, clientSecret };
  }

  /**
   * Decrypts and validates the state.
   *
   * Authenticated encryption does most of the work: a state anyone tampered
   * with fails to decrypt rather than decrypting into something they chose. The
   * expiry and the provider check close the rest — a state minted for Google
   * must not be replayed against GitHub.
   */
  private readState(state: string, provider: FederatedProvider): StatePayload {
    let payload: StatePayload;

    try {
      payload = JSON.parse(this.encryptor.decrypt(state)) as StatePayload;
    } catch {
      throw AppError.unauthenticated("The sign-in request is not valid. Start again.");
    }

    if (payload.provider !== provider) {
      throw AppError.unauthenticated("The sign-in request is not valid. Start again.");
    }

    if (this.clock.now() - payload.issuedAt > STATE_TTL_MS) {
      throw AppError.unauthenticated("The sign-in request expired. Start again.");
    }

    return payload;
  }

  private redirectUri(provider: FederatedProvider): string {
    // Built from configuration rather than from the incoming request: deriving
    // it from a Host header lets an attacker who can set that header redirect
    // the authorization code to themselves. The callback lives on the API host,
    // not the console proxy — the proxy requires a session, and this route
    // exists to produce one.
    return `${this.config.publicApiUrl()}/auth/oauth/${provider}/callback`;
  }

  /**
   * Only same-origin paths survive.
   *
   * An open redirect on a sign-in flow is a phishing primitive: sign in here,
   * get bounced somewhere that asks again.
   */
  private safeRedirect(path: string): string {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("://")) {
      return "/dashboard";
    }
    return path;
  }

  private async recordAudit(
    provider: FederatedProvider,
    userId: string | null,
    email: string,
    status: "success" | "failure" | "denied",
    metadata: Record<string, string>,
    origin: RequestOrigin,
    at: number,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: null,
        actorUserId: userId,
        actorApiKeyId: null,
        actorEmail: email || null,
        actorName: "unknown",
        action: `auth.oauth.${provider}`,
        resourceType: "session",
        resourceId: userId,
        status,
        ip: origin.ip,
        userAgent: origin.userAgent,
        requestId: origin.requestId,
        metadata,
        occurredAt: at,
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }
}
