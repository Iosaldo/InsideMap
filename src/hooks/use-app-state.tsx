"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { REFERENCE_NOW, TIME_RANGES } from "@/lib/constants";
import type { Environment, TimeRangeKey } from "@/types/common";

interface AppState {
  timeRange: TimeRangeKey;
  setTimeRange: (range: TimeRangeKey) => void;
  /** When set, every chart also renders the equivalent window one period earlier. */
  compareEnabled: boolean;
  toggleCompare: () => void;
  environment: Environment;
  setEnvironment: (environment: Environment) => void;
  /** Resolved window derived from the selected range and the anchor below. */
  window: { from: number; to: number };
  now: number;
}

const AppStateContext = createContext<AppState | null>(null);

/** How often relative timestamps ("2m ago") are recomputed. */
const CLOCK_INTERVAL_MS = 30_000;

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("24h");
  const [compareEnabled, setCompareEnabled] = useState(false);
  const [environment, setEnvironment] = useState<Environment>("production");

  /**
   * The console's only clock.
   *
   * Server and client must render byte-identical markup and the server cannot
   * know the browser's time, so both start at `REFERENCE_NOW` and the real time
   * takes over on mount. No data has arrived by then — the query cache is
   * client-side — so nothing is ever painted with the seed value.
   *
   * It is deliberately the only one. While part of the console had a live clock
   * and part still read the mock dataset's fixed one, a signal detected a minute
   * ago rendered as "4d from now", and the half that was fixed hid the half that
   * was not.
   */
  const [now, setNow] = useState(REFERENCE_NOW);

  /**
   * Separate from `now`, and not a tick behind it.
   *
   * This window feeds query keys. Sliding it every time the clock ticks would
   * refetch every list in the console on a 30-second timer, so it is anchored
   * when the range is chosen — which is also what "last 24 hours" means to
   * whoever chose it.
   */
  const [anchor, setAnchor] = useState(REFERENCE_NOW);

  useEffect(() => {
    setNow(Date.now());

    // Relative times go stale on their own; without a tick, "2m ago" stays "2m
    // ago" for as long as an operator leaves the console open.
    const timer = setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  // Runs on mount as well as on every range change, which is what moves the
  // window off the seed before the first query keys are built.
  useEffect(() => {
    setAnchor(Date.now());
  }, [timeRange]);

  const toggleCompare = useCallback(() => setCompareEnabled((value) => !value), []);

  const value = useMemo<AppState>(() => {
    const duration = TIME_RANGES[timeRange].durationMs;
    return {
      timeRange,
      setTimeRange,
      compareEnabled,
      toggleCompare,
      environment,
      setEnvironment,
      window: { from: anchor - duration, to: anchor },
      now,
    };
  }, [timeRange, compareEnabled, toggleCompare, environment, anchor, now]);

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState() {
  const context = useContext(AppStateContext);
  if (!context) throw new Error("useAppState must be used inside AppStateProvider");
  return context;
}
