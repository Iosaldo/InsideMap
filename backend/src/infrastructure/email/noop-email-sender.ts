import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../config/config.service";
import type { EmailSender, EmailSendResult, OutboundEmail } from "../../ports";

/**
 * The email sender for a deployment with no email provider.
 *
 * It reports `delivered: false` and captures the last message so tests — and a
 * local dump behind `DEV_RETURN_EMAIL_LINKS` — can redeem a token without the
 * HTTP response ever carrying one. Logging the body would put reset links in
 * the aggregator; only the recipient and subject are logged.
 */
@Injectable()
export class NoopEmailSender implements EmailSender {
  readonly configured = false;

  private readonly logger = new Logger(NoopEmailSender.name);
  private last: OutboundEmail | null = null;

  constructor(private readonly config: AppConfigService) {}

  async send(message: OutboundEmail): Promise<EmailSendResult> {
    this.last = message;

    this.logger.warn(
      `No email provider configured — "${message.subject}" for ${message.to} was not sent.`,
    );

    if (this.config.get("DEV_RETURN_EMAIL_LINKS") === "true" && !this.config.isProduction) {
      const dump = join(process.cwd(), ".insidemap-mailbox.json");
      writeFileSync(dump, JSON.stringify(message, null, 2), "utf8");
    }

    return {
      delivered: false,
      reason: "no_email_provider_configured",
    };
  }

  lastSent(): OutboundEmail | null {
    return this.last;
  }
}
