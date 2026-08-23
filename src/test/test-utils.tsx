import type { ReactElement, ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderOptions } from "@testing-library/react";

import { AppStateProvider } from "@/hooks/use-app-state";

/**
 * A `QueryClient` tuned for tests: retries would just make failing-request
 * tests slow (and timeout-flaky), and the console's own default retry logic
 * is exercised separately in `Providers` — components under test only need
 * a client that resolves in one attempt.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
}

function AllProviders({ children }: { children: ReactNode }) {
  const client = createTestQueryClient();
  return (
    <QueryClientProvider client={client}>
      <AppStateProvider>{children}</AppStateProvider>
    </QueryClientProvider>
  );
}

/** Renders with the same provider stack most features implicitly depend on (TanStack Query + app state). */
export function renderWithProviders(ui: ReactElement, options?: Omit<RenderOptions, "wrapper">) {
  return render(ui, { wrapper: AllProviders, ...options });
}

export * from "@testing-library/react";
