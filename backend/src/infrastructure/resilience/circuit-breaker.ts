import { Injectable } from "@nestjs/common";

/**
 * In-process circuit for outbound providers.
 *
 * Keyed by the caller — `connector:{org}:{vendor}` or `outbound:{webhookId}` —
 * so one tenant's GitHub 429 does not skip another tenant's Stripe destination.
 * State is per process: replicas each learn independently, which is the right
 * bias. Sharing it would mean a single Redis blip opening every circuit.
 */

const FAILURES_TO_OPEN = 3;
const DEFAULT_COOLDOWN_MS = 60_000;

interface CircuitState {
  failures: number;
  openUntil: number;
}

@Injectable()
export class CircuitBreaker {
  private readonly states = new Map<string, CircuitState>();

  isOpen(key: string, now: number): boolean {
    const state = this.states.get(key);
    if (!state) return false;
    return state.openUntil > now;
  }

  recordSuccess(key: string): void {
    this.states.delete(key);
  }

  /**
   * Counts a failure. Opens after {@link FAILURES_TO_OPEN} consecutive ones.
   * Returns whether the circuit is now open.
   */
  recordFailure(key: string, now: number, cooldownMs = DEFAULT_COOLDOWN_MS): boolean {
    const state = this.states.get(key) ?? { failures: 0, openUntil: 0 };
    state.failures += 1;
    if (state.failures >= FAILURES_TO_OPEN) {
      state.openUntil = now + cooldownMs;
    }
    this.states.set(key, state);
    return state.openUntil > now;
  }

  /** Opens immediately — a 429 with Retry-After, not a slow drip of errors. */
  trip(key: string, now: number, cooldownMs: number): void {
    const state = this.states.get(key) ?? { failures: 0, openUntil: 0 };
    state.failures += 1;
    state.openUntil = now + cooldownMs;
    this.states.set(key, state);
  }
}

export function connectorCircuitKey(organizationId: string, vendor: string): string {
  return `connector:${organizationId}:${vendor}`;
}

export function outboundCircuitKey(webhookId: string): string {
  return `outbound:${webhookId}`;
}
