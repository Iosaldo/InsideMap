"use client";

import { useEffect, useState } from "react";

import { REFERENCE_NOW } from "@/lib/constants";

/**
 * The wall clock, for screens reading live data.
 *
 * The console has two clocks while it has two data sources. Mock-backed screens
 * are generated around `REFERENCE_NOW` and must keep using it, or their windows
 * select nothing; screens reading the API need the real time, or a signal
 * detected a minute ago renders as "4d from now" — which is what happened the
 * first time signals went live.
 *
 * This hook is therefore deliberately named for the situation rather than
 * generically: it exists because part of the app is real and part is fixtures,
 * and it should be deleted along with the last mock.
 *
 * Server rendering uses `REFERENCE_NOW` so the markup is deterministic, and the
 * real time takes over on mount. Relative timestamps are the only thing that
 * changes, which is why the elements using it are marked to tolerate it.
 */
export function useLiveClock(intervalMs = 30_000): number {
  const [now, setNow] = useState(REFERENCE_NOW);

  useEffect(() => {
    setNow(Date.now());

    // Relative times go stale on their own; without a tick, "2m ago" stays "2m
    // ago" for as long as an operator leaves the console open.
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}
