"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  ACCEPTED_CONSENT,
  OPEN_COOKIE_PREFERENCES_EVENT,
  REJECTED_CONSENT,
  readConsent,
  writeConsent,
  type CookieConsent,
  type OptionalCookieCategory,
} from "@/lib/cookie-consent";

const CHOICES: { id: OptionalCookieCategory; label: string; detail: string }[] = [
  {
    id: "functional",
    label: "Functional",
    detail: "Preferences that are useful but not required. None are set today.",
  },
  {
    id: "analytics",
    label: "Analytics",
    detail: "Site measurement. No analytics tag is loaded, even if you allow this.",
  },
  {
    id: "marketing",
    label: "Marketing",
    detail: "Advertising. Nothing in this category is loaded today.",
  },
];

export function CookieBanner() {
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [manage, setManage] = useState(false);
  const [draft, setDraft] = useState<CookieConsent>(REJECTED_CONSENT());

  useEffect(() => {
    const existing = readConsent();
    setOpen(existing === null);
    if (existing) setDraft(existing);
    setReady(true);

    const reopen = () => {
      setDraft(readConsent() ?? REJECTED_CONSENT());
      setManage(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_COOKIE_PREFERENCES_EVENT, reopen);
    return () => window.removeEventListener(OPEN_COOKIE_PREFERENCES_EVENT, reopen);
  }, []);

  if (!ready || !open) return null;

  function save(consent: CookieConsent) {
    writeConsent(consent);
    setOpen(false);
    setManage(false);
  }

  return (
    <div
      role="dialog"
      aria-labelledby="cookie-title"
      aria-describedby="cookie-body"
      className="fixed inset-x-0 bottom-0 z-[60] border-t border-border bg-popover/95 p-4 shadow-overlay backdrop-blur-md sm:p-5"
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <div>
          <h2 id="cookie-title" className="text-sm font-semibold">
            Cookies
          </h2>
          <p id="cookie-body" className="mt-1 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Strictly necessary cookies keep you signed in. Optional cookies stay off until you allow them. No
            analytics or marketing tag is loaded before that choice.{" "}
            <Link href="/cookies" className="text-foreground underline-offset-4 hover:underline">
              Cookie policy
            </Link>
          </p>
        </div>

        {manage && (
          <fieldset className="grid gap-2 sm:grid-cols-3">
            <legend className="sr-only">Optional cookies</legend>
            {CHOICES.map((choice) => (
              <label key={choice.id} className="flex gap-2 rounded-md border border-border p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={draft[choice.id]}
                  onChange={(event) => setDraft((current) => ({ ...current, [choice.id]: event.target.checked }))}
                />
                <span>
                  <span className="font-medium text-foreground">{choice.label}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{choice.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={() => setManage((value) => !value)}>
            {manage ? "Hide choices" : "Manage"}
          </Button>
          <Button type="button" variant="outline" onClick={() => save(REJECTED_CONSENT())}>
            Reject optional
          </Button>
          {manage ? (
            <Button type="button" onClick={() => save({ ...draft, necessary: true, updatedAt: new Date().toISOString() })}>
              Save choices
            </Button>
          ) : (
            <Button type="button" onClick={() => save(ACCEPTED_CONSENT())}>
              Accept all
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function OpenCookiePreferences() {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => window.dispatchEvent(new Event(OPEN_COOKIE_PREFERENCES_EVENT))}
    >
      Cookie settings
    </Button>
  );
}
