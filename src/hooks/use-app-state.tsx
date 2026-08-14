"use client";

import {
  createContext,
  useCallback,
  useContext,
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
  organizationId: string;
  setOrganizationId: (id: string) => void;
  /** Resolved window derived from the selected range and the reference clock. */
  window: { from: number; to: number };
  now: number;
}

const AppStateContext = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("24h");
  const [compareEnabled, setCompareEnabled] = useState(false);
  const [environment, setEnvironment] = useState<Environment>("production");
  const [organizationId, setOrganizationId] = useState("org_acme");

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
      window: { from: REFERENCE_NOW - duration, to: REFERENCE_NOW },
      now: REFERENCE_NOW,
    };
  }, [timeRange, compareEnabled, toggleCompare, environment, organizationId]);

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState() {
  const context = useContext(AppStateContext);
  if (!context) throw new Error("useAppState must be used inside AppStateProvider");
  return context;
}
