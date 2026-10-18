/**
 * First-party record of cookie choices.
 *
 * Stored in localStorage, not as a tracking cookie. Strictly necessary session
 * cookies are set by the server and do not wait on this choice.
 *
 * Non-essential scripts must call `hasConsent` before loading. Nothing in the
 * app currently loads analytics or marketing tags.
 */

export const CONSENT_STORAGE_KEY = "insidemap.cookie-consent";
export const CONSENT_EVENT = "insidemap:cookie-consent";
export const OPEN_COOKIE_PREFERENCES_EVENT = "insidemap:open-cookie-preferences";

export type OptionalCookieCategory = "functional" | "analytics" | "marketing";

export interface CookieConsent {
  necessary: true;
  functional: boolean;
  analytics: boolean;
  marketing: boolean;
  updatedAt: string;
}

export const REJECTED_CONSENT = (): CookieConsent => ({
  necessary: true,
  functional: false,
  analytics: false,
  marketing: false,
  updatedAt: new Date().toISOString(),
});

export const ACCEPTED_CONSENT = (): CookieConsent => ({
  necessary: true,
  functional: true,
  analytics: true,
  marketing: true,
  updatedAt: new Date().toISOString(),
});

export function readConsent(): CookieConsent | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CookieConsent>;
    if (parsed.necessary !== true) return null;
    return {
      necessary: true,
      functional: parsed.functional === true,
      analytics: parsed.analytics === true,
      marketing: parsed.marketing === true,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeConsent(consent: CookieConsent): void {
  window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(consent));
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: consent }));
}

/** True only after the visitor opted in. Necessary cookies are not gated here. */
export function hasConsent(category: OptionalCookieCategory): boolean {
  const consent = readConsent();
  return consent?.[category] === true;
}
