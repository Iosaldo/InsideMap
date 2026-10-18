import type { AppConfigService } from "../../config/config.service";
import type { EmailSender } from "../../ports";

/**
 * Whether console sessions require a verified address.
 *
 * Production boots only with a mailer, so the gate always runs there. Tests
 * prove the gate against `NoopEmailSender`. Local development without
 * `EMAIL_FROM` and SMTP / a mail webhook cannot deliver a link, and locking the
 * console behind one would make the product unusable — WP-5 gates once mail
 * works.
 */
export function emailVerificationIsEnforced(
  email: Pick<EmailSender, "configured">,
  config: Pick<AppConfigService, "isProduction" | "isTest">,
): boolean {
  if (config.isProduction || config.isTest) return true;
  return email.configured;
}
