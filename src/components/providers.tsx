"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";

import { TooltipProvider } from "@/components/ui/overlays";
import { AppStateProvider } from "@/hooks/use-app-state";
import { ApiError } from "@/lib/api/client";

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            retry: (failureCount, error) => {
              // Retrying a permanent answer just delays it. 403 and 404 will
              // not change; neither will a 501 from a domain this backend does
              // not implement.
              if (
                error instanceof ApiError &&
                (error.status === 403 || error.status === 404 || error.status === 501)
              ) {
                return false;
              }
              return failureCount < 2;
            },
          },
          mutations: { retry: false },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
        <AppStateProvider>
          <TooltipProvider delayDuration={220} skipDelayDuration={400}>
            {children}
            <Toaster
              position="bottom-right"
              toastOptions={{
                classNames: {
                  toast:
                    "!bg-popover !border-border !text-foreground !rounded-lg !text-xs !shadow-overlay",
                  description: "!text-muted-foreground",
                  actionButton: "!bg-primary !text-primary-foreground",
                },
              }}
            />
          </TooltipProvider>
        </AppStateProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
