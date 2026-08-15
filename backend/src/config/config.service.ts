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
}
