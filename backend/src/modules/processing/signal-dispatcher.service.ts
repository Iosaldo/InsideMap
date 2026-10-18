import { createHmac } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../config/config.service";
import { assertPublicHttpsUrl } from "../../infrastructure/net/ssrf";
import type { Signal } from "../../domain/signals/signal";
import {
  CLOCK,
  ID_GENERATOR,
  NOTIFICATION_REPOSITORY,
  WEBHOOK_REPOSITORY,
  type Clock,
  type DeliverableWebhook,
  type IdGenerator,
  type NotificationRepository,
  type WebhookRepository,
} from "../../ports";
import {
  CircuitBreaker,
  outboundCircuitKey,
} from "../../infrastructure/resilience/circuit-breaker";

/**
 * Telling somebody a signal was raised.
 *
 * Detection has always written signals and stopped there: the bell icon in the
 * console read a table nothing wrote, and the outbound `webhook_endpoints` table
 * had delivery counters nothing could increment. A detector nobody hears from is
 * a detector that may as well not run.
 *
 * Two destinations, deliberately different in how failure is treated:
 *
 *   - the **in-app notification** is a database write next to one that already
 *     succeeded, so a failure there is a bug worth logging loudly;
 *   - an **outbound delivery** crosses the network to somebody else's service,
 *     so failure is ordinary and is recorded as a counter rather than raised.
 *
 * Neither may fail the evaluation that produced the signal. The signal is
 * already persisted, and losing detection work because Slack was down would
 * trade the durable thing for the ephemeral one.
 */

/** The only event type emitted today. Named in the schema's own doc comment. */
export const SIGNAL_RAISED = "signal.raised";

/** Severities worth interrupting somebody over. */
const NOTIFIABLE = new Set(["high", "critical"]);

/**
 * Attempts per destination.
 *
 * `ponytail:` inline and bounded rather than a durable outbound queue — two
 * tries absorb a connection reset, and anything longer belongs on the event
 * stream, which already has at-least-once semantics if delivery volume ever
 * justifies it.
 */
const MAX_ATTEMPTS = 2;

@Injectable()
export class SignalDispatcherService {
  private readonly logger = new Logger(SignalDispatcherService.name);

  constructor(
    private readonly config: AppConfigService,
    @Inject(NOTIFICATION_REPOSITORY) private readonly notifications: NotificationRepository,
    @Inject(WEBHOOK_REPOSITORY) private readonly webhooks: WebhookRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly circuits: CircuitBreaker,
  ) {}

  /** Announces newly raised signals. Never throws. */
  async announce(signals: readonly Signal[]): Promise<void> {
    for (const signal of signals) {
      await this.notify(signal);
      await this.deliver(signal);
    }
  }

  /**
   * Raises an in-app notification, for signals severe enough to warrant one.
   *
   * Addressed to the tenant rather than fanned out per member: the nullable
   * `userId` exists for exactly this, and writing one row per person would turn
   * a signal into a hundred writes and a hundred things to mark read.
   */
  private async notify(signal: Signal): Promise<void> {
    if (!NOTIFIABLE.has(signal.severity)) return;

    try {
      await this.notifications.create({
        id: this.ids.generate("ntf"),
        organizationId: signal.organizationId,
        userId: null,
        kind: signal.category === "sla" ? "sla-risk" : "critical-signal",
        title: signal.title,
        body: signal.summary,
        href: `/signals/${signal.id}`,
        readAt: null,
        createdAt: this.clock.now(),
      });
    } catch (error) {
      this.logger.warn({ error, signalId: signal.id }, "could not raise a notification");
    }
  }

  private async deliver(signal: Signal): Promise<void> {
    let destinations: DeliverableWebhook[];

    try {
      destinations = await this.webhooks.listDeliverable(signal.organizationId, SIGNAL_RAISED);
    } catch (error) {
      this.logger.warn({ error, signalId: signal.id }, "could not read outbound destinations");
      return;
    }

    const limit = this.config.get("OUTBOUND_MAX_IN_FLIGHT");
    await mapLimit(destinations, limit, async (destination) => {
      const key = outboundCircuitKey(destination.id);
      const now = this.clock.now();

      if (this.circuits.isOpen(key, now)) {
        this.logger.warn(
          { webhookId: destination.id },
          "outbound delivery skipped; circuit is open",
        );
        return;
      }

      const body = JSON.stringify(this.render(signal, destination.format));
      const delivered = await this.attempt(destination, body);

      if (delivered) this.circuits.recordSuccess(key);
      else this.circuits.recordFailure(key, this.clock.now());

      try {
        await this.webhooks.recordDelivery(
          destination.id,
          delivered ? "success" : "failure",
          this.clock.now(),
        );
      } catch (error) {
        this.logger.warn({ error, webhookId: destination.id }, "could not record a delivery");
      }
    });
  }

  private async attempt(destination: DeliverableWebhook, body: string): Promise<boolean> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        await assertPublicHttpsUrl(destination.url);

        const response = await fetch(destination.url, {
          method: "POST",
          headers: this.headers(destination, body),
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(this.config.get("OUTBOUND_TIMEOUT_MS")),
        });

        if (response.status >= 300 && response.status < 400) {
          this.logger.warn(
            { webhookId: destination.id, status: response.status },
            "outbound delivery redirected; the Location is not followed",
          );
          return false;
        }

        if (response.ok) return true;

        // A 4xx is the far end saying the request is wrong, and repeating it
        // unchanged will be wrong again. Only a 5xx or a transport error is
        // worth a second attempt.
        if (response.status < 500) {
          this.logger.warn(
            { webhookId: destination.id, status: response.status },
            "outbound delivery refused",
          );
          return false;
        }
      } catch (error) {
        // Logged by id, never by URL: a Slack or Teams incoming-webhook URL is
        // itself the credential, and a log line carrying one hands it to
        // everyone who can read logs.
        this.logger.warn({ error, webhookId: destination.id, attempt }, "outbound delivery failed");
      }
    }

    return false;
  }

  private headers(destination: DeliverableWebhook, body: string): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };

    // Signed only for generic destinations. Slack and Teams carry their secret
    // in the URL path and ignore — or reject — unexpected headers, so there is
    // nothing for a signature to prove to them.
    if (destination.format === "generic") {
      const timestamp = Math.floor(this.clock.now() / 1000);
      const signature = createHmac("sha256", destination.secret)
        .update(`${timestamp}.`)
        .update(body)
        .digest("hex");

      headers["X-InsideMap-Signature"] = `t=${timestamp},v1=${signature}`;
      headers["X-InsideMap-Event"] = SIGNAL_RAISED;
    }

    return headers;
  }

  /**
   * Shapes the payload for its destination.
   *
   * Slack renders `text` and ignores everything else; Teams renders a
   * MessageCard and ignores everything else; a generic endpoint wants the signal.
   * One body would be unreadable in two of the three, which is why `format` is a
   * column rather than a guess made from the URL.
   */
  private render(signal: Signal, format: DeliverableWebhook["format"]): unknown {
    const link = `${this.config.get("CONSOLE_URL")}/signals/${signal.id}`;
    const headline = `${severityLabel(signal.severity)} · ${signal.title}`;

    if (format === "slack") {
      return { text: `*${headline}*\n${signal.summary}\n<${link}|Open in InsideMap>` };
    }

    if (format === "teams") {
      return {
        "@type": "MessageCard",
        "@context": "https://schema.org/extensions",
        summary: headline,
        themeColor: signal.severity === "critical" ? "D93025" : "E37400",
        title: headline,
        text: signal.summary,
        potentialAction: [
          {
            "@type": "OpenUri",
            name: "Open in InsideMap",
            targets: [{ os: "default", uri: link }],
          },
        ],
      };
    }

    return {
      event: SIGNAL_RAISED,
      signal: {
        id: signal.id,
        title: signal.title,
        summary: signal.summary,
        severity: signal.severity,
        category: signal.category,
        confidence: signal.confidence,
        processName: signal.processName,
        detectedAt: signal.detectedAt,
        url: link,
      },
    };
  }
}

function severityLabel(severity: string): string {
  return severity.charAt(0).toUpperCase() + severity.slice(1);
}

/**
 * Runs `fn` over `items` with at most `limit` in flight.
 *
 * A hung destination is bounded by the fetch timeout; this is what stops ten
 * of those from becoming a serial 50-second stall of the worker loop.
 */
async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const executing = new Set<Promise<void>>();

  for (const item of items) {
    const run: Promise<void> = fn(item).finally(() => executing.delete(run));
    executing.add(run);
    if (executing.size >= limit) await Promise.race(executing);
  }

  await Promise.all(executing);
}
