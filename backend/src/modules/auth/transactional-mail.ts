/**
 * One-time links that belong in mail, not in HTTP.
 *
 * Verification and password-reset tokens must never appear on a response, but
 * they do have to be clickable once they land in an inbox. Both flows share
 * the same console query parameter (`?token=`), so the URL shape lives here
 * rather than being restated next to each `email.send`.
 */

export interface TransactionalMailBody {
  /** Plain text, including the URL and the raw token as a fallback. */
  body: string;
  /** Multipart alternative. Senders that cannot carry HTML omit this. */
  html: string;
}

/**
 * Console URL for a one-time token page.
 *
 * Trailing slashes on `CONSOLE_URL` are stripped so a configured
 * `https://app.example/` does not produce `https://app.example//verify-email`.
 * The token is query-encoded: it is drawn from base64url today, but a future
 * alphabet must not break the link.
 */
export function consoleTokenUrl(
  consoleUrl: string,
  path: "/verify-email" | "/reset-password",
  token: string,
): string {
  const base = consoleUrl.replace(/\/+$/, "");
  return `${base}${path}?token=${encodeURIComponent(token)}`;
}

export function verificationMail(consoleUrl: string, token: string): TransactionalMailBody {
  return tokenMail({
    intro: "Confirm this address for your InsideMap account.",
    url: consoleTokenUrl(consoleUrl, "/verify-email", token),
    linkLabel: "Verify your InsideMap address",
    tokenLine: `Use this token within 24 hours: ${token}`,
    outro: "If you did not create an account, you can ignore this.",
  });
}

export function passwordResetMail(consoleUrl: string, token: string): TransactionalMailBody {
  return tokenMail({
    intro: "Someone asked to reset the password for this address.",
    url: consoleTokenUrl(consoleUrl, "/reset-password", token),
    linkLabel: "Reset your InsideMap password",
    tokenLine: `Use this token within the next hour: ${token}`,
    outro: "If it was not you, nothing has changed and you can ignore this.",
  });
}

export function invitationMail(consoleUrl: string, token: string, organizationName: string): TransactionalMailBody {
  return tokenMail({
    intro: `You were invited to ${organizationName} on InsideMap.`,
    url: consoleTokenUrl(consoleUrl, "/reset-password", token),
    linkLabel: "Set your password and join",
    tokenLine: `Use this token within 7 days: ${token}`,
    outro: "If you were not expecting this, you can ignore it.",
  });
}

function tokenMail(input: {
  intro: string;
  url: string;
  linkLabel: string;
  tokenLine: string;
  outro: string;
}): TransactionalMailBody {
  const { intro, url, linkLabel, tokenLine, outro } = input;
  return {
    body: `${intro}\n\n${linkLabel}:\n${url}\n\n${tokenLine}\n\n${outro}`,
    html:
      `<p>${escapeHtml(intro)}</p>` +
      `<p><a href="${escapeHtml(url)}">${escapeHtml(linkLabel)}</a></p>` +
      `<p>${escapeHtml(tokenLine)}</p>` +
      `<p>${escapeHtml(outro)}</p>`,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
