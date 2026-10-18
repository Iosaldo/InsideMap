import {
  ConnectorError,
  type ConnectorAuthorizeInput,
  type ConnectorContext,
  type ConnectorExchangeInput,
  type ConnectorHealthResult,
  type ConnectorProvider,
  type ConnectorRefreshInput,
  type ConnectorResource,
  type ConnectorSubscription,
  type ConnectorToken,
} from "./connector";

/**
 * Slack, as a source of events.
 *
 * Events API is one Request URL per app (`POST /webhooks/slack`), signed with
 * the app Signing Secret. Connecting a workspace does not register a webhook:
 * it stores `team_id` and joins the channels the operator picked. Message
 * bodies stay with Slack; the adapter redacts them.
 */

const API = "https://slack.com/api";
const REQUEST_TIMEOUT_MS = 10_000;

async function slackFetch(url: string, init: RequestInit): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (response.status === 429) {
    const wait = retryAfterMs(response);
    throw new ConnectorError(
      `Slack rate-limited the request. Retry after ${Math.ceil(wait / 1000)} seconds.`,
      429,
      wait,
    );
  }

  return response;
}

function retryAfterMs(response: Response): number {
  const raw = response.headers.get("retry-after");
  if (!raw) return 60_000;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  return 60_000;
}

function headers(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "InsideMap",
  };
}

type SlackApiEnvelope = {
  ok?: boolean;
  error?: string;
};

async function slackJson<T extends SlackApiEnvelope>(response: Response): Promise<T> {
  const body = (await response.json()) as T;
  if (!response.ok || body.ok === false) {
    throw new ConnectorError(slackReason(body.error, response.status), response.status);
  }
  return body;
}

function slackReason(error: string | undefined, status: number): string {
  if (error === "invalid_auth" || error === "token_revoked" || error === "not_authed") {
    return "Slack no longer recognises this authorization. Connect the workspace again.";
  }
  if (error === "missing_scope") {
    return "The Slack app is missing a required scope. Reinstall it with the scopes InsideMap listed.";
  }
  if (error === "channel_not_found") {
    return "That channel is not visible to this Slack app.";
  }
  if (error === "method_not_supported_for_channel_type") {
    return "This Slack app cannot join that kind of channel.";
  }
  return error ? `Slack refused: ${error}` : `HTTP ${status}`;
}

function absoluteHttpUrl(uri: string): string {
  const trimmed = uri.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  throw new ConnectorError(
    "Slack OAuth requires an http(s) redirect URI. Set PUBLIC_API_URL (local: http://localhost:4000/api/v1).",
  );
}

export class SlackConnector implements ConnectorProvider {
  readonly vendor = "slack";
  readonly label = "Slack";
  readonly authMode = "oauth" as const;
  readonly registersDeliveryUrl = false;

  authorizeUrl(input: ConnectorAuthorizeInput): string {
    const redirectUri = absoluteHttpUrl(input.redirectUri);
    // Slack bot tokens are a confidential web install. PKCE on the authorize
    // URL makes Slack treat localhost as a desktop redirect and refuse bot
    // scopes. Never send code_challenge here; do not enable PKCE on the Slack app.
    const params = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: redirectUri,
      scope: input.scopes,
      state: input.state,
    });
    return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
  }

  async exchange(input: ConnectorExchangeInput): Promise<ConnectorToken> {
    const params = new URLSearchParams({
      code: input.code,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: absoluteHttpUrl(input.redirectUri),
    });

    const response = await slackFetch(`${API}/oauth.v2.access`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "InsideMap" },
      body: params,
    });

    const body = await slackJson<{
      ok?: boolean;
      error?: string;
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      team?: { id?: string; name?: string };
    }>(response);

    if (!body.access_token || !body.team?.id) {
      throw new ConnectorError("Slack returned no bot token or workspace id.", response.status);
    }

    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: typeof body.expires_in === "number" ? Date.now() + body.expires_in * 1000 : null,
      scopes: (body.scope ?? "").split(",").map((scope) => scope.trim()).filter(Boolean),
      externalId: body.team.id,
      accountLabel: body.team.name ?? null,
    };
  }

  async refresh(input: ConnectorRefreshInput): Promise<ConnectorToken> {
    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    });

    const response = await slackFetch(`${API}/oauth.v2.access`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "InsideMap" },
      body: params,
    });

    const body = await slackJson<{
      ok?: boolean;
      error?: string;
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      team?: { id?: string; name?: string };
    }>(response);

    if (!body.access_token) {
      throw new ConnectorError("Slack returned no access token on refresh.", response.status);
    }

    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? input.refreshToken,
      expiresAt: typeof body.expires_in === "number" ? Date.now() + body.expires_in * 1000 : null,
      scopes: (body.scope ?? "").split(",").map((scope) => scope.trim()).filter(Boolean),
      externalId: body.team?.id ?? null,
      accountLabel: body.team?.name ?? null,
    };
  }

  async listResources(connection: ConnectorContext): Promise<ConnectorResource[]> {
    const accessToken = connection.accessToken;
    if (!accessToken) {
      throw new ConnectorError("This integration has not been authorized.");
    }
    const channels: ConnectorResource[] = [];
    let cursor = "";

    for (let page = 0; page < 10; page += 1) {
      const params = new URLSearchParams({
        types: "public_channel,private_channel",
        exclude_archived: "true",
        limit: "200",
      });
      if (cursor) params.set("cursor", cursor);

      const response = await slackFetch(`${API}/conversations.list?${params.toString()}`, {
        headers: headers(accessToken),
      });

      const body = await slackJson<{
        ok?: boolean;
        error?: string;
        channels?: Array<{
          id?: string;
          name?: string;
          is_private?: boolean;
          is_archived?: boolean;
          purpose?: { value?: string };
        }>;
        response_metadata?: { next_cursor?: string };
      }>(response);

      for (const channel of body.channels ?? []) {
        if (!channel.id || channel.is_archived) continue;
        channels.push({
          id: channel.id,
          label: channel.name ? `#${channel.name}` : channel.id,
          description: channel.purpose?.value ?? "",
          private: channel.is_private === true,
          type: "channel",
        });
      }

      cursor = body.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }

    return channels;
  }

  async subscribe(input: {
    accessToken: string;
    resourceId: string;
    deliveryUrl: string;
    secret: string;
  }): Promise<ConnectorSubscription> {
    const response = await slackFetch(`${API}/conversations.join`, {
      method: "POST",
      headers: headers(input.accessToken),
      body: JSON.stringify({ channel: input.resourceId }),
    });

    const body = await slackJson<{
      ok?: boolean;
      error?: string;
      channel?: { id?: string };
    }>(response);

    return { subscriptionId: body.channel?.id ?? input.resourceId };
  }

  async unsubscribe(input: {
    accessToken: string;
    resourceId: string;
    subscriptionId: string;
  }): Promise<void> {
    const channel = input.subscriptionId || input.resourceId;
    const response = await slackFetch(`${API}/conversations.leave`, {
      method: "POST",
      headers: headers(input.accessToken),
      body: JSON.stringify({ channel }),
    });

    const body = (await response.json()) as SlackApiEnvelope;
    if (body.ok === false && body.error !== "not_in_channel" && body.error !== "channel_not_found") {
      throw new ConnectorError(slackReason(body.error, response.status), response.status);
    }
  }

  async test(connection: ConnectorContext): Promise<ConnectorHealthResult> {
    if (!connection.accessToken) {
      return { ok: false, detail: "This Slack integration has no bot token." };
    }

    try {
      const response = await slackFetch(`${API}/auth.test`, { headers: headers(connection.accessToken) });
      const body = await slackJson<{ ok?: boolean; error?: string; team?: string }>(response);
      return {
        ok: true,
        detail: body.team ? `Slack can reach the ${body.team} workspace.` : "Slack accepted the bot token.",
      };
    } catch (error) {
      return {
        ok: false,
        detail: error instanceof ConnectorError ? error.message : "Slack could not be reached.",
      };
    }
  }
}
