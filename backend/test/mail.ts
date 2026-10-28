import type { OutboundEmail } from "../src/ports";

/**
 * Pulls the one-time token out of a captured message.
 *
 * Reset and verification bodies both keep `Use this token within …: <token>`
 * as a fallback next to the console link, so tests do not have to know which
 * flow wrote the mail — only that HTTP did not return the credential.
 */
export function tokenFromEmail(message: OutboundEmail | null | undefined): string {
  if (!message) throw new Error("expected an outbound email to have been captured");

  const match = message.body.match(/Use this token within[^:]*:\s+(\S+)/);
  if (!match?.[1]) {
    throw new Error("outbound email did not contain a one-time token");
  }

  return match[1];
}
