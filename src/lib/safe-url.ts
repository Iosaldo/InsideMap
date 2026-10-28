/**
 * URL checks used before the console follows a value that came from the API.
 *
 * Checkout sessions, invoice pages, connector OAuth starts and otpauth links
 * are all rendered or assigned as `href` / `location`. A `javascript:` or
 * `data:` value from a buggy or compromised API would otherwise become XSS.
 * These helpers are the choke point so each call site does not invent its own
 * protocol check.
 */

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

/**
 * True for an http(s) URL we are willing to send the browser to.
 *
 * `https:` is always accepted. `http:` is accepted only for loopback, so a
 * local Stripe CLI or OAuth stub still works and a cleartext internet URL does
 * not.
 */
export function isSafeHttpUrl(value: string | null | undefined): boolean {
  if (!value) return false;

  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && LOOPBACK_HOST.test(url.host);
  } catch {
    return false;
  }
}

/** True for an authenticator provisioning URI (`otpauth://totp/...`). */
export function isOtpauthUrl(value: string | null | undefined): boolean {
  if (!value) return false;

  try {
    return new URL(value).protocol === "otpauth:";
  } catch {
    return false;
  }
}
