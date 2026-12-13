import {
  ConnectorError,
  type ConnectorAuthorizeInput,
  type ConnectorContext,
  type ConnectorExchangeInput,
  type ConnectorProvider,
  type ConnectorResource,
  type ConnectorSubscription,
  type ConnectorToken,
} from "./connector";

/**
 * GitHub, as a source of events.
 *
 * The events subscribed to are exactly those `GitHubAdapter` normalizes —
 * outcome, duration, correlation, a branch/tag lifecycle, or a pull-request
 * review. `pull_request_review` is required so an AI PR merged with no human
 * approval can be distinguished from a hook that never saw reviews.
 * Subscribing to more would bank deliveries the normalizer discards, which
 * costs the operator rate limit and tells them nothing.
 *
 * Note on PKCE: GitHub's OAuth Apps ignore `code_challenge`. It is sent anyway
 * because it costs nothing and the parameter is harmless where unsupported, but
 * the defence against a forged callback here is the authenticated encryption on
 * `state`, not PKCE.
 *
 * Existing webhooks keep the event list they were created with. Reconnect
 * PATCHes `/repos/{repo}/hooks/{id}` so a live integration picks up `create`,
 * `delete` and `pull_request_review` without minting a second hook. Disconnect
 * then reconnect also works: unsubscribe deletes the hook, subscribe POSTs a
 * new one with the current list.
 */

const API = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 10_000;

/** See the class comment: these mirror what `GitHubAdapter` normalizes. */
export const GITHUB_SUBSCRIBED_EVENTS = [
  "push",
  "pull_request",
  "pull_request_review",
  "workflow_run",
  "check_run",
  "deployment_status",
  "create",
  "delete",
] as const;

/**
 * GitHub's own explanation of a refusal.
 *
 * Worth the few lines: every failure here is a permission, a policy or a URL
 * the provider rejected, and only GitHub knows which. Reporting our own guess
 * instead sent an operator hunting through scopes for what was actually a
 * delivery URL GitHub would not post to.
 */
async function reason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      message?: string;
      errors?: Array<{ message?: string }>;
    };
    const details = (body.errors ?? [])
      .map((error) => error.message)
      .filter((message): message is string => Boolean(message))
      .join("; ");

    return [body.message, details].filter(Boolean).join(" - ") || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

function headers(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "InsideMap",
  };
}

function retryAfterMs(response: Response): number {
  const raw = response.headers.get("retry-after");
  if (!raw) return 60_000;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const at = Date.parse(raw);
  if (!Number.isNaN(at)) return Math.max(0, at - Date.now());

  return 60_000;
}

async function githubFetch(url: string, init: RequestInit): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (response.status === 429) {
    const wait = retryAfterMs(response);
    throw new ConnectorError(
      `GitHub rate-limited the request. Retry after ${Math.ceil(wait / 1000)} seconds.`,
      429,
      wait,
    );
  }

  return response;
}

export class GitHubConnector implements ConnectorProvider {
  readonly vendor = "github";
  readonly label = "GitHub";
  readonly authMode = "oauth" as const;
  readonly registersDeliveryUrl = true;

  authorizeUrl(input: ConnectorAuthorizeInput): string {
    const params = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      scope: input.scopes,
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
    });

    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchange(input: ConnectorExchangeInput): Promise<ConnectorToken> {
    const response = await githubFetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        code: input.code,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      }),
    });

    if (!response.ok) {
      throw new ConnectorError("GitHub refused the authorization code.", response.status);
    }

    const body = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    // GitHub reports exchange failures with HTTP 200 and an `error` field, so a
    // status check alone would let an empty token through.
    if (body.error || !body.access_token) {
      throw new ConnectorError(
        body.error_description ?? "GitHub returned no access token.",
        response.status,
      );
    }

    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      // OAuth Apps issue non-expiring tokens unless the app opts in to rotation.
      expiresAt:
        typeof body.expires_in === "number" ? Date.now() + body.expires_in * 1000 : null,
      scopes: (body.scope ?? "").split(",").map((scope) => scope.trim()).filter(Boolean),
    };
  }

  /**
   * Repositories this token can put a webhook on.
   *
   * Filtered to `permissions.admin`, because only a repository admin may create
   * a hook. Listing the rest would offer choices that fail with a 403 after the
   * operator has already picked one.
   */
  async listResources(connection: ConnectorContext): Promise<ConnectorResource[]> {
    const accessToken = connection.accessToken;
    if (!accessToken) {
      throw new ConnectorError("This integration has not been authorized.");
    }
    const params = new URLSearchParams({
      per_page: "100",
      sort: "updated",
      affiliation: "owner,collaborator,organization_member",
    });

    const response = await githubFetch(`${API}/user/repos?${params.toString()}`, {
      headers: headers(accessToken),
    });

    if (!response.ok) {
      throw new ConnectorError(
        `GitHub would not list your repositories: ${await reason(response)}`,
        response.status,
      );
    }

    const repositories = (await response.json()) as Array<{
      full_name?: string;
      description?: string | null;
      private?: boolean;
      permissions?: { admin?: boolean };
    }>;

    return repositories
      .filter((repository) => repository.permissions?.admin === true && repository.full_name)
      .map((repository) => ({
        id: repository.full_name!,
        label: repository.full_name!,
        description: repository.description ?? "",
        private: repository.private === true,
      }));
  }

  async subscribe(input: {
    accessToken: string;
    resourceId: string;
    deliveryUrl: string;
    secret: string;
  }): Promise<ConnectorSubscription> {
    const response = await githubFetch(`${API}/repos/${input.resourceId}/hooks`, {
      method: "POST",
      headers: { ...headers(input.accessToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "web",
        active: true,
        events: GITHUB_SUBSCRIBED_EVENTS,
        config: {
          url: input.deliveryUrl,
          content_type: "json",
          secret: input.secret,
          insecure_ssl: "0",
        },
      }),
    });

    if (!response.ok) {
      // 422 covers both "hook already exists" and "that delivery URL is not one
      // we will post to". If a hook with this URL is already there, PATCH its
      // event list rather than claiming the first when it was the second, so a
      // previously connected repo starts receiving pull_request_review, create
      // and delete without asking the operator to disconnect.
      if (response.status === 422) {
        const existing = await findHookByUrl(input.accessToken, input.resourceId, input.deliveryUrl);
        if (existing) {
          await patchHookEvents(input.accessToken, input.resourceId, existing.id);
          return { subscriptionId: String(existing.id) };
        }
      }
      throw new ConnectorError(
        `GitHub would not create the webhook for ${input.resourceId}: ${await reason(response)}`,
        response.status,
      );
    }

    const hook = (await response.json()) as { id?: number };
    if (typeof hook.id !== "number") {
      throw new ConnectorError("GitHub created the webhook but returned no id.", response.status);
    }

    return { subscriptionId: String(hook.id) };
  }

  /**
   * Updates the event list on a webhook that already exists.
   *
   * Called on reconnect so operators who connected before `create`/`delete`
   * or `pull_request_review` were subscribed start receiving them without
   * disconnecting. Secret and delivery URL are left alone — rotating those
   * is a different operation.
   */
  async syncSubscription(input: {
    accessToken: string;
    resourceId: string;
    subscriptionId: string;
  }): Promise<void> {
    await patchHookEvents(input.accessToken, input.resourceId, input.subscriptionId);
  }

  async unsubscribe(input: {
    accessToken: string;
    resourceId: string;
    subscriptionId: string;
  }): Promise<void> {
    const response = await githubFetch(
      `${API}/repos/${input.resourceId}/hooks/${input.subscriptionId}`,
      { method: "DELETE", headers: headers(input.accessToken) },
    );

    // Already gone is the outcome we wanted. Anything else is worth reporting:
    // a webhook we failed to remove keeps delivering after a disconnect.
    if (!response.ok && response.status !== 404) {
      throw new ConnectorError(
        `GitHub would not remove the webhook: ${await reason(response)}`,
        response.status,
      );
    }
  }
}

interface GitHubHook {
  id: number;
  config?: { url?: string };
}

async function patchHookEvents(
  accessToken: string,
  resourceId: string,
  subscriptionId: string | number,
): Promise<void> {
  const response = await githubFetch(`${API}/repos/${resourceId}/hooks/${subscriptionId}`, {
    method: "PATCH",
    headers: { ...headers(accessToken), "Content-Type": "application/json" },
    body: JSON.stringify({ events: GITHUB_SUBSCRIBED_EVENTS, active: true }),
  });

  if (!response.ok) {
    throw new ConnectorError(
      `GitHub would not update the webhook for ${resourceId}: ${await reason(response)}`,
      response.status,
    );
  }
}

async function findHookByUrl(
  accessToken: string,
  resourceId: string,
  deliveryUrl: string,
): Promise<GitHubHook | null> {
  const response = await githubFetch(`${API}/repos/${resourceId}/hooks?per_page=100`, {
    headers: headers(accessToken),
  });

  if (!response.ok) return null;

  const hooks = (await response.json()) as GitHubHook[];
  return hooks.find((hook) => hook.config?.url === deliveryUrl && typeof hook.id === "number") ?? null;
}
