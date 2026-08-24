import { createHash, randomBytes } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import { ConnectorRegistry } from "./connectors/connector.registry";
import { ConnectorError, type ConnectorProvider, type ConnectorResource } from "./connectors/connector";
import { findCatalogueEntry, type CatalogueEntry } from "./catalogue";
import { processScopeKeyForResource } from "../../domain/processes/correlation";
import { IntegrationsService } from "./integrations.service";
import { AppConfigService } from "../../config/config.service";
import { AppError } from "../../common/errors/app-error";
import type { RequestOrigin } from "../auth/auth.service";
import {
  AUDIT_LOG,
  CLOCK,
  ENCRYPTOR,
  ID_GENERATOR,
  INTEGRATION_CREDENTIAL_REPOSITORY,
  INTEGRATION_REPOSITORY,
  PROCESS_REPOSITORY,
  type AuditLog,
  type Clock,
  type Encryptor,
  type IdGenerator,
  type IntegrationCredentialRepository,
  type IntegrationRecord,
  type IntegrationRepository,
  type ProcessRepository,
} from "../../ports";

/**
 * Connecting a source by authorizing it at the provider.
 *
 * Three legs, and the shape of all three is forced by one fact: the API
 * authenticates Bearer tokens and nothing else, so the browser arriving back
 * from GitHub carries no identity at all. Everything the callback needs to know
 * therefore has to travel inside `state`, which is encrypted and authenticated —
 * a tampered one fails to decrypt rather than decrypting into something the
 * attacker chose. This mirrors `modules/auth/oauth/oauth.service.ts`, which
 * solved the same problem for sign-in.
 *
 *   1. `begin`    — authenticated. Seals org + actor into the state, hands back
 *                   the consent URL.
 *   2. `complete` — public. Opens the state, exchanges the code, and writes an
 *                   integration that is authorized but not yet pointed at
 *                   anything.
 *   3. `select`   — authenticated. Registers the webhook at the provider, which
 *                   is the step that actually makes events flow.
 *
 * Nothing here is connected until leg 3 succeeds, because until then there is
 * genuinely nothing delivering.
 */

/** How long a round trip through the provider may take. */
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * How much history detection considers for a CI pipeline.
 *
 * Six hours, against the platform default of five minutes. A repository produces
 * a handful of workflow runs an hour, so a five-minute window is empty by
 * construction and no rate computed from it means anything.
 */
const CI_DETECTION_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * Where each connector's credentials live in configuration.
 *
 * A literal map rather than `${vendor.toUpperCase()}_CLIENT_ID` with a cast:
 * the string-built version compiles for any vendor and returns undefined for one
 * whose variables were never declared, which turns a typo into a runtime "not
 * configured" instead of a compile error.
 *
 * These are the *connector* credentials, not the sign-in ones. GitHub matches a
 * redirect_uri on host and port, and the two flows return to different hosts, so
 * one OAuth App cannot serve both.
 */
const CLIENT_CONFIG = {
  github: { id: "GITHUB_CONNECTOR_CLIENT_ID", secret: "GITHUB_CONNECTOR_CLIENT_SECRET" },
} as const satisfies Record<
  string,
  { id: "GITHUB_CONNECTOR_CLIENT_ID"; secret: "GITHUB_CONNECTOR_CLIENT_SECRET" }
>;

interface StatePayload {
  vendor: string;
  organizationId: string;
  actorUserId: string;
  codeVerifier: string;
  nonce: string;
  issuedAt: number;
}

export interface AuthorizationStart {
  url: string;
  /** What the operator is about to grant, so it can be said before they leave. */
  grantSummary: string;
}

/** Where the callback sends the browser, and why. */
export type CallbackOutcome =
  | { kind: "authorized"; integrationId: string }
  | { kind: "refused"; reason: string };

@Injectable()
export class IntegrationsOAuthService {
  private readonly logger = new Logger(IntegrationsOAuthService.name);

  constructor(
    private readonly registry: ConnectorRegistry,
    private readonly integrationsService: IntegrationsService,
    private readonly config: AppConfigService,
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(PROCESS_REPOSITORY) private readonly processes: ProcessRepository,
    @Inject(INTEGRATION_CREDENTIAL_REPOSITORY)
    private readonly credentials: IntegrationCredentialRepository,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  /** Leg 1. Authenticated, so the state can be sealed with who is asking. */
  begin(organizationId: string, vendor: string, actorUserId: string): AuthorizationStart {
    const { connector, entry, clientId } = this.usableConnector(vendor);

    // 32 bytes base64url sits inside PKCE's 43..128 character range with no
    // padding to strip. GitHub's OAuth Apps ignore the challenge, but sending it
    // costs nothing and a connector that honours it gets the protection.
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");

    const state = this.encryptor.encrypt(
      JSON.stringify({
        vendor: connector.vendor,
        organizationId,
        actorUserId,
        codeVerifier,
        nonce: randomBytes(16).toString("base64url"),
        issuedAt: this.clock.now(),
      } satisfies StatePayload),
    );

    return {
      grantSummary: entry.oauth.grantSummary,
      url: connector.authorizeUrl({
        clientId,
        redirectUri: this.redirectUri(connector.vendor),
        state,
        scopes: entry.oauth.scopes,
        codeChallenge,
      }),
    };
  }

  /**
   * Leg 2. Public — it exists to establish a credential, so it cannot require one.
   *
   * Returns an outcome rather than throwing for expected refusals, so the
   * controller can land the browser somewhere that explains itself instead of
   * showing a JSON error page.
   */
  async complete(
    vendor: string,
    code: string,
    state: string,
    origin: RequestOrigin,
  ): Promise<CallbackOutcome> {
    const { connector, clientId, clientSecret } = this.usableConnector(vendor);
    const payload = this.readState(state, connector.vendor);
    const now = this.clock.now();

    let token;
    try {
      token = await connector.exchange({
        code,
        clientId,
        clientSecret,
        redirectUri: this.redirectUri(connector.vendor),
        codeVerifier: payload.codeVerifier,
      });
    } catch (error) {
      this.logger.warn({ error, vendor: connector.vendor }, "connector exchange failed");
      await this.recordAudit(payload, "integration.authorized", null, "failure", {
        vendor: connector.vendor,
        reason: "exchange_failed",
      }, origin, now);
      return { kind: "refused", reason: "exchange_failed" };
    }

    const integration = await this.pendingOrNewIntegration(payload, origin);

    await this.credentials.save(
      integration.id,
      {
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: token.expiresAt,
        scopes: token.scopes,
      },
      now,
    );

    await this.recordAudit(payload, "integration.authorized", integration.id, "success", {
      vendor: connector.vendor,
      scopes: token.scopes.join(","),
    }, origin, now);

    return { kind: "authorized", integrationId: integration.id };
  }

  /**
   * The row to attach this authorization to.
   *
   * Reuses an integration that was authorized but never pointed at a resource,
   * rather than creating a second one: `@@unique([organizationId, vendor,
   * externalId])` would refuse it anyway, and an operator who abandoned the
   * picker and started again means "try that again", not "connect twice".
   */
  private async pendingOrNewIntegration(
    payload: StatePayload,
    origin: RequestOrigin,
  ): Promise<IntegrationRecord> {
    const existing = await this.integrations.list(payload.organizationId, {});
    const pending = existing.find(
      (integration) => integration.vendor === payload.vendor && integration.externalId === null,
    );

    if (pending) return pending;

    // Disconnected, deliberately: access has been granted but nothing has been
    // chosen to read from, so nothing is delivering yet.
    const created = await this.integrationsService.create(
      payload.organizationId,
      { vendor: payload.vendor, state: "disconnected" },
      origin,
      payload.actorUserId,
    );

    const record = await this.integrations.find(payload.organizationId, created.integration.id);
    if (!record) throw AppError.notFound("integration");

    return record;
  }

  /** Leg 3a. What this integration's token can be pointed at. */
  async listResources(organizationId: string, id: string): Promise<ConnectorResource[]> {
    const { connector, accessToken } = await this.authorized(organizationId, id);

    try {
      return await connector.listResources(accessToken);
    } catch (error) {
      throw this.asAppError(error, connector);
    }
  }

  /**
   * Leg 3b. Point the integration at a resource and register the webhook.
   *
   * The order matters: the webhook is created at the provider *before* the row
   * is moved to connected, so a failure at GitHub leaves an integration that
   * still says it is not receiving anything — which is true.
   */
  async selectResource(
    organizationId: string,
    id: string,
    resourceId: string,
    origin: RequestOrigin,
    actorUserId: string,
  ): Promise<void> {
    const { connector, accessToken, integration } = await this.authorized(organizationId, id);
    const now = this.clock.now();

    const subscription = await this.subscribe(connector, accessToken, organizationId, id, resourceId, {
      actorUserId,
      origin,
    });

    await this.recordAudit(
      { organizationId, actorUserId },
      "integration.webhook.registered",
      id,
      "success",
      {
        vendor: connector.vendor,
        resource: resourceId,
        subscriptionId: subscription.subscriptionId,
      },
      origin,
      now,
    );

    const attached = await this.integrations.update(organizationId, id, {
      name: `${connector.label} · ${resourceId}`,
      externalId: resourceId,
      settings: {
        ...integration.settings,
        repository: resourceId,
        subscriptionId: subscription.subscriptionId,
      },
    });
    if (!attached) throw AppError.notFound("integration");

    await this.integrations.setState(organizationId, id, "connected", now);

    await this.provisionProcess(organizationId, id, connector.vendor, resourceId, now);

    await this.recordAudit(
      { organizationId, actorUserId },
      "integration.resource.selected",
      id,
      "success",
      {
        vendor: connector.vendor,
        resource: resourceId,
        from: integration.state,
        to: "connected",
      },
      origin,
      now,
    );
  }

  /**
   * Gives the connected resource a process to be judged as.
   *
   * Without this the scope its events land on has no configuration at all: the
   * SLA detector cannot run, impact reports no currency figure, and the
   * repository never appears on `/processes`. Connecting is the only moment the
   * platform legitimately knows a process exists — nobody would think to create
   * one by hand for a repository they just linked.
   *
   * What it provisions is deliberately thin. Business impact, SLA target and
   * cost per failure stay unset, because those are organizational facts the
   * platform cannot observe and a provisioned guess would put invented numbers
   * in front of somebody making a decision. The detection window is different —
   * it is a property of the traffic, not of the business, and this is the one
   * place that knows the traffic is a CI pipeline.
   *
   * Failure here does not fail the connection: the webhook is already registered
   * at the provider and the integration is already connected, and unwinding that
   * over a process row would leave a live webhook nothing is listening to.
   */
  private async provisionProcess(
    organizationId: string,
    integrationId: string,
    vendor: string,
    resourceId: string,
    now: number,
  ): Promise<void> {
    const scopeKey = processScopeKeyForResource(vendor, resourceId);
    if (scopeKey === null) return;

    try {
      const process = await this.processes.provisionForScope({
        id: this.ids.generate("prc"),
        organizationId,
        scopeKey,
        displayName: `${resourceId} CI`,
        slug: scopeKey.replace(/^process:/, ""),
        description: `Continuous integration for ${resourceId}, connected from ${vendor}.`,
        detectionWindowMs: CI_DETECTION_WINDOW_MS,
        createdAt: now,
      });

      await this.processes.linkIntegration(process.id, integrationId);
    } catch (error) {
      this.logger.warn(
        { error, organizationId, integrationId },
        "could not provision a process for the connected resource",
      );
    }
  }

  /**
   * Registers the webhook, with a freshly minted signing secret.
   *
   * Rotating rather than reading the existing secret back is what lets the
   * integration repository keep its promise that no method on it returns
   * credential material. Nothing needs to decrypt a webhook secret to do this —
   * both sides simply learn a new one.
   */
  private async subscribe(
    connector: ConnectorProvider,
    accessToken: string,
    organizationId: string,
    id: string,
    resourceId: string,
    actor: { actorUserId: string; origin: RequestOrigin },
  ): Promise<{ subscriptionId: string }> {
    const secret = randomBytes(32).toString("base64url");
    const prefix = await this.credentials.rotateWebhookSecret(organizationId, id, secret);

    // Recorded because it is a credential change: after this the previous
    // signing secret stops verifying, and an operator reading the trail should
    // be able to see when that happened and why.
    if (prefix !== null) {
      await this.recordAudit(
        { organizationId, actorUserId: actor.actorUserId },
        "integration.secret.rotated",
        id,
        "success",
        { vendor: connector.vendor, reason: "webhook_registration" },
        actor.origin,
        this.clock.now(),
      );
    }

    if (!prefix) {
      throw AppError.validation(
        "This integration has no delivery credential",
        "Its API key was revoked. Remove the integration and connect it again.",
      );
    }

    try {
      return await connector.subscribe({
        accessToken,
        resourceId,
        deliveryUrl: `${this.integrationsService.publicApiUrl()}/webhooks/${connector.vendor}/${prefix}`,
        secret,
      });
    } catch (error) {
      throw this.asAppError(error, connector);
    }
  }

  /**
   * Removes the webhook at the provider, if this integration has one.
   *
   * Called when an authorized integration is disconnected. Without it the state
   * column would say disconnected while the provider kept delivering and
   * ingestion kept accepting — ingestion authenticates against the API key and
   * never reads the integration row, so the column alone stops nothing.
   *
   * Failure is logged, not raised: the operator asked to disconnect, and a
   * provider that will not co-operate must not block that.
   */
  async unsubscribeIfAuthorized(organizationId: string, id: string): Promise<void> {
    const integration = await this.integrations.find(organizationId, id);
    if (!integration) return;

    const subscriptionId = integration.settings["subscriptionId"];
    if (integration.externalId === null || typeof subscriptionId !== "string") return;

    const connector = this.registry.get(integration.vendor);
    const credential = await this.credentials.read(id);
    if (!connector || !credential) return;

    try {
      await connector.unsubscribe({
        accessToken: credential.accessToken,
        resourceId: integration.externalId,
        subscriptionId,
      });
    } catch (error) {
      this.logger.warn({ error, integrationId: id }, "could not remove the provider webhook");
    }
  }

  /** Re-registers after a reconnect, so the same button means the same thing. */
  async resubscribeIfAuthorized(
    organizationId: string,
    id: string,
    actor: { actorUserId: string; origin: RequestOrigin },
  ): Promise<void> {
    const integration = await this.integrations.find(organizationId, id);
    if (!integration?.externalId) return;

    const connector = this.registry.get(integration.vendor);
    const credential = await this.credentials.read(id);
    if (!connector || !credential) return;

    const subscription = await this.subscribe(
      connector,
      credential.accessToken,
      organizationId,
      id,
      integration.externalId,
      actor,
    );

    await this.integrations.update(organizationId, id, {
      settings: { ...integration.settings, subscriptionId: subscription.subscriptionId },
    });
  }

  /** True when this vendor connects by authorization rather than by handover. */
  isAuthorizationVendor(vendor: string): boolean {
    return findCatalogueEntry(vendor)?.oauth !== undefined;
  }

  private async authorized(
    organizationId: string,
    id: string,
  ): Promise<{ connector: ConnectorProvider; accessToken: string; integration: IntegrationRecord }> {
    const integration = await this.integrations.find(organizationId, id);
    if (!integration) throw AppError.notFound("integration");

    const connector = this.registry.get(integration.vendor);
    if (!connector) {
      throw AppError.validation(
        "This integration is not authorized through a provider",
        `${integration.vendor} is connected by configuring a webhook at the provider, not by signing in.`,
      );
    }

    const credential = await this.credentials.read(id);
    if (!credential) {
      throw AppError.validation(
        "This integration has not been authorized",
        `Connect ${connector.label} again to grant access.`,
      );
    }

    return { connector, accessToken: credential.accessToken, integration };
  }

  /** The connector, its catalogue entry, and its credentials — or a refusal saying which is missing. */
  private usableConnector(vendor: string): {
    connector: ConnectorProvider;
    entry: CatalogueEntry & { oauth: NonNullable<CatalogueEntry["oauth"]> };
    clientId: string;
    clientSecret: string;
  } {
    const entry = findCatalogueEntry(vendor);
    if (!entry?.oauth) throw AppError.notFound("connector");

    const connector = this.registry.get(vendor);
    if (!connector) throw AppError.notFound("connector");

    // A connector whose events the pipeline cannot normalize is refused before
    // the operator is sent anywhere — granting access at the provider to feed an
    // integration that would reject every delivery is worse than saying no.
    this.integrationsService.assertAvailable(entry);

    const keys = CLIENT_CONFIG[vendor as keyof typeof CLIENT_CONFIG];
    const clientId = keys ? this.config.get(keys.id) : undefined;
    const clientSecret = keys ? this.config.get(keys.secret) : undefined;

    // Both halves or none: an id without a secret fails at the token exchange,
    // by which point the operator has already been to the provider and back.
    if (!clientId || !clientSecret) {
      throw AppError.dependencyUnavailable(
        `Connecting ${connector.label} is not configured on this deployment.`,
      );
    }

    return {
      connector,
      entry: entry as CatalogueEntry & { oauth: NonNullable<CatalogueEntry["oauth"]> },
      clientId,
      clientSecret,
    };
  }

  /**
   * Opens the state.
   *
   * Authenticated encryption does most of the work — a tampered state fails to
   * decrypt rather than decrypting into something chosen. The vendor check stops
   * a state minted for one provider being replayed against another, and the TTL
   * bounds how long a leaked authorization URL stays useful.
   */
  private readState(state: string, vendor: string): StatePayload {
    let payload: StatePayload;

    try {
      payload = JSON.parse(this.encryptor.decrypt(state)) as StatePayload;
    } catch {
      throw AppError.unauthenticated("This connection request is not valid. Start again.");
    }

    if (payload.vendor !== vendor || !payload.organizationId || !payload.actorUserId) {
      throw AppError.unauthenticated("This connection request is not valid. Start again.");
    }

    if (this.clock.now() - payload.issuedAt > STATE_TTL_MS) {
      throw AppError.unauthenticated("This connection request expired. Start again.");
    }

    return payload;
  }

  /**
   * Built from configuration, never from the request.
   *
   * Deriving it from a Host header lets anyone who can set that header send the
   * authorization code somewhere else. It points at the API directly rather than
   * through the console's proxy, which follows redirects server-side and drops
   * `location` — a callback routed through it could never bounce the browser home.
   */
  private redirectUri(vendor: string): string {
    return `${this.integrationsService.publicApiUrl()}/integrations/oauth/${vendor}/callback`;
  }

  private asAppError(error: unknown, connector: ConnectorProvider): AppError {
    if (error instanceof ConnectorError) {
      return AppError.validation(`${connector.label} refused the request`, error.message);
    }

    this.logger.warn({ error, vendor: connector.vendor }, "connector call failed");
    return AppError.dependencyUnavailable(`${connector.label} could not be reached.`);
  }

  private async recordAudit(
    payload: Pick<StatePayload, "organizationId" | "actorUserId">,
    action: string,
    resourceId: string | null,
    status: "success" | "failure" | "denied",
    metadata: Record<string, string>,
    origin: RequestOrigin,
    at: number,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: payload.organizationId,
        actorUserId: payload.actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action,
        resourceType: "integration",
        resourceId,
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
