import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";

import { AppConfigService } from "../../config/config.service";
import type { EmailSender, EmailSendResult, OutboundEmail } from "../../ports";

const SEND_TIMEOUT_MS = 8_000;

/**
 * Present only in tests. Nest must not treat the optional transport argument
 * as a dependency: its type is erased, so the runtime token becomes `Object`
 * and the application fails to boot.
 */
const SMTP_TRANSPORT = Symbol("SmtpTransport");

/**
 * Whether the SMTP session should use TLS from the first byte (`true`) or
 * start plain and upgrade (`false`). Port 465 is implicit TLS; 587 is STARTTLS.
 */
export function smtpUsesImplicitTls(
  port: number,
  flag: "true" | "false" | undefined,
): boolean {
  if (flag === "true") return true;
  if (flag === "false") return false;
  return port === 465;
}

export function createSmtpTransport(config: AppConfigService): Transporter {
  const host = config.get("SMTP_HOST");
  if (!host) {
    throw new Error("SMTP_HOST is required for the nodemailer mailer");
  }

  const port = config.get("SMTP_PORT");
  const user = config.get("SMTP_USER");
  const pass = config.get("SMTP_PASS");

  return nodemailer.createTransport({
    host,
    port,
    secure: smtpUsesImplicitTls(port, config.get("SMTP_SECURE")),
    auth: user && pass ? { user, pass } : undefined,
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  });
}

/**
 * Delivers mail over SMTP through Nodemailer.
 *
 * Tokens for reset and verification live in the body, so this adapter is the
 * only process that ever sees them leave the API, and the HTTP response never
 * carries them.
 */
@Injectable()
export class NodemailerEmailSender implements EmailSender {
  readonly configured = true;

  private readonly logger = new Logger(NodemailerEmailSender.name);
  private readonly from: string;
  private readonly transporter: Transporter;

  constructor(
    config: AppConfigService,
    @Optional() @Inject(SMTP_TRANSPORT) transporter?: Transporter,
  ) {
    const from = config.get("EMAIL_FROM");
    if (!from) {
      throw new Error("EMAIL_FROM is required for the nodemailer mailer");
    }
    this.from = from;
    this.transporter = transporter ?? createSmtpTransport(config);
  }

  async send(message: OutboundEmail): Promise<EmailSendResult> {
    try {
      await this.transporter.sendMail({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.body,
        ...(message.html ? { html: message.html } : {}),
      });
      return { delivered: true };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(`SMTP failed for "${message.subject}" to ${message.to}: ${detail}`);
      return { delivered: false, reason: "smtp_unreachable" };
    }
  }

  lastSent(): OutboundEmail | null {
    return null;
  }
}
