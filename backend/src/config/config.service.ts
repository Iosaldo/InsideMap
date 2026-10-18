import { Injectable } from "@nestjs/common";

import { loadConfiguration, type AppConfig } from "./configuration";

/**
 * Typed access to the validated environment.
 *
 * Injected rather than read from `process.env` at point of use, so that
 * configuration is resolved once, validated once, and can be substituted in
 * tests without mutating global state.
 */
@Injectable()
export class AppConfigService {
  private readonly config: AppConfig;

  constructor(overrides?: Partial<NodeJS.ProcessEnv>) {
    this.config = loadConfiguration(
      overrides ? { ...process.env, ...overrides } : process.env,
    );
  }

  get<K extends keyof AppConfig>(key: K): AppConfig[K] {
    return this.config[key];
  }

  get all(): AppConfig {
    return this.config;
  }

  get isProduction(): boolean {
    return this.config.NODE_ENV === "production";
  }

  get isTest(): boolean {
    return this.config.NODE_ENV === "test";
  }

  /**
   * Where providers reach this API from the public internet.
   *
   * Sign-in OAuth callbacks and webhook URLs are both composed from this, so a
   * GitHub OAuth App's Authorization callback URL can be registered exactly
   * once against a host GitHub can actually redirect a browser to.
   *
   * Falls back to the local bind address so development works with no extra
   * configuration. That value is only correct when the API is genuinely
   * reachable there — see `PUBLIC_API_URL`.
   */
  publicApiUrl(): string {
    const configured = this.get("PUBLIC_API_URL");
    if (configured) return configured.replace(/\/+$/, "");

    return `http://localhost:${this.get("PORT")}${this.get("API_BASE_PATH")}`;
  }
}
