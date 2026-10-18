import { Injectable } from "@nestjs/common";

import { GitHubConnector } from "./github.connector";
import { SlackConnector } from "./slack.connector";
import type { ConnectorProvider } from "./connector";

/**
 * The connectors this build knows how to authorize against.
 *
 * Registration is unconditional and says nothing about whether the deployment
 * has credentials for it — `IntegrationsOAuthService` decides that, so a vendor
 * nobody implemented (404) stays distinguishable from one this deployment has
 * not configured (503).
 *
 * The `register()` override exists for tests, which stand a fake in front of
 * GitHub rather than reaching api.github.com. Same escape hatch, same reason, as
 * `OAuthProviderRegistry`.
 */
@Injectable()
export class ConnectorRegistry {
  private readonly connectors = new Map<string, ConnectorProvider>();

  constructor(connectors: readonly ConnectorProvider[] = [new GitHubConnector(), new SlackConnector()]) {
    for (const connector of connectors) this.connectors.set(connector.vendor, connector);
  }

  register(connector: ConnectorProvider): void {
    this.connectors.set(connector.vendor, connector);
  }

  get(vendor: string): ConnectorProvider | null {
    return this.connectors.get(vendor) ?? null;
  }
}
