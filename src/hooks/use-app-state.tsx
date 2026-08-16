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

import { API_MODE } from "@/lib/api/client";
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
  organizationId: string;
  setOrganizationId: (id: string) => void;
  /** Resolved window derived from the selected range and the clock. */
  window: { from: number; to: number };
  now: number;
}

const AppStateContext = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("24h");
  const [compareEnabled, setCompareEnabled] = useState(false);
  const [environment, setEnvironment] = useState<Environment>("production");
  const [organizationId, setOrganizationId] = useState("org_acme");

  /**
   * The clock.
   *
   * Against the bundled dataset this is a fixed instant, and it has to be: the
   * app renders the same values on the server and on the client, and a `now`
   * that differed between them would be a hydration mismatch on every timestamp
   * in the product.
   *
   * Against a real backend a fixed instant in 2026 would ask for a window that
   * contains none of the events that actually arrived, so the clock has to be
   * real. It is adopted *after mount* — the same treatment the theme gets, and
   * for the same reason: the server cannot know it, so the first render must not
   * depend on it.
   */
  const [now, setNow] = useState(REFERENCE_NOW);

  useEffect(() => {
    if (API_MODE !== "http") return;

    setNow(Date.now());
    // A live view whose window never advances silently stops showing new events.
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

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
      organizationId,
      setOrganizationId,
      window: { from: now - duration, to: now },
      now,
    };
  }, [timeRange, compareEnabled, toggleCompare, environment, organizationId, now]);

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState() {
  const context = useContext(AppStateContext);
  if (!context) throw new Error("useAppState must be used inside AppStateProvider");
  return context;
}
