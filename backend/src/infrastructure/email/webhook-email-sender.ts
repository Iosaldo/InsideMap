import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../config/config.service";
import type { EmailSender, EmailSendResult, OutboundEmail } from "../../ports";

/**
 * Delivers mail by POSTing to an operator-configured webhook.
 *
 * Fallback when SMTP is not configured. A deployment points `EMAIL_WEBHOOK_URL`
 * at whatever actually sends — Resend, Postmark, a worker they own — and we
 * hand that endpoint the address, the subject, the body, and HTML when the
 * message carries it. The token that
 * makes a reset or a verification link work lives in the body, so this adapter
 * is the only process that ever sees it leave the API, and the HTTP response
 * never carries it.
 */
@Injectable()
export class WebhookEmailSender implements EmailSender {
  readonly configured = true;

  private readonly logger = new Logger(WebhookEmailSender.name);
  private readonly endpoint: string;
  private readonly from: string;

  constructor(config: AppConfigService) {
    const endpoint = config.get("EMAIL_WEBHOOK_URL");
    const from = config.get("EMAIL_FROM");
    if (!endpoint || !from) {
      throw new Error("EMAIL_WEBHOOK_URL and EMAIL_FROM are required for the webhook mailer");
    }
    this.endpoint = endpoint;
    this.from = from;
  }

  async send(message: OutboundEmail): Promise<EmailSendResult> {
    try {
      const response = await fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: this.from,
          to: message.to,
          subject: message.subject,
          text: message.body,
          ...(message.html ? { html: message.html } : {}),
        }),
        signal: AbortSignal.timeout(8_000),
      });

      if (!response.ok) {
        this.logger.warn(
          `Mail webhook rejected "${message.subject}" for ${message.to} with HTTP ${response.status}.`,
        );
        return { delivered: false, reason: `webhook_http_${response.status}` };
      }

      return { delivered: true };
    } catch (error) {
      this.logger.warn(
        { error },
        `Mail webhook failed for "${message.subject}" to ${message.to}.`,
      );
      return { delivered: false, reason: "webhook_unreachable" };
    }
  }

  lastSent(): OutboundEmail | null {
    return null;
  }
}
