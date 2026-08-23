import { Injectable, Logger } from "@nestjs/common";

import type { EmailSender, EmailSendResult, OutboundEmail } from "../../ports";

/**
 * The email sender for a deployment with no email provider.
 *
 * This project has never had one — `AccountsService` already works around it by
 * returning the verification token in the response for the console to display,
 * rather than mailing a link nobody would receive.
 *
 * The important property is that it reports `delivered: false`. A no-op that
 * claimed success would make every flow that depends on delivery — password
 * reset above all — look finished while being a dead end: the API would answer
 * "check your inbox" for a message that was never sent. Callers read this flag
 * and fall back to showing the token, which is the honest behaviour and matches
 * what signup already does.
 *
 * Replacing this with a real provider is a one-line change in
 * `InfrastructureModule`; nothing else needs to know.
 */
@Injectable()
export class NoopEmailSender implements EmailSender {
  private readonly logger = new Logger(NoopEmailSender.name);

  async send(message: OutboundEmail): Promise<EmailSendResult> {
    // The recipient and subject are logged; the body is not. Reset and
    // verification links are credentials, and a log file is exactly the place
    // they should not accumulate.
    this.logger.warn(
      `No email provider configured — "${message.subject}" for ${message.to} was not sent.`,
    );

    return {
      delivered: false,
      reason: "no_email_provider_configured",
    };
  }
}
