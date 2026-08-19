"use client";

import { useState } from "react";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";

import { TooltipProvider } from "@/components/ui/overlays";
import { AppStateProvider } from "@/hooks/use-app-state";
import { ApiError } from "@/lib/api/client";

/**
 * Sends a signed-out visitor to the sign-in page.
 *
 * A full page load rather than a client navigation, on purpose: the middleware
 * has to run, and every cached query in memory belongs to a session that no
 * longer exists. `replace` so the back button cannot return to a view the API
 * would now refuse.
 */
function redirectToSignIn(): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/login")) return;

  const next = `${window.location.pathname}${window.location.search}`;
  window.location.replace(`/login?next=${encodeURIComponent(next)}`);
}

function isSessionExpired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // The proxy refreshes what it can before returning a 401, so one
        // arriving here means the session is genuinely over. Handling it in one
        // place beats every screen inventing its own answer to "signed out".
        queryCache: new QueryCache({
          onError: (error) => {
            if (isSessionExpired(error)) redirectToSignIn();
          },
        }),
        mutationCache: new MutationCache({
          onError: (error) => {
            if (isSessionExpired(error)) redirectToSignIn();
          },
        }),
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            retry: (failureCount, error) => {
<<<<<<< HEAD
              // Retrying a permanent answer just delays it. 403 and 404 will
              // not change; neither will a 501 from a domain this backend does
              // not implement.
              if (
                error instanceof ApiError &&
                (error.status === 403 || error.status === 404 || error.status === 501)
=======
              // Retrying a 401, 403 or 404 just delays the real answer. The 401
              // case matters most: the proxy already tried to refresh the
              // session before returning it, so repeating the request cannot
              // produce a different outcome — it only postpones the redirect to
              // the sign-in page.
              if (
                error instanceof ApiError &&
                (error.status === 401 || error.status === 403 || error.status === 404)
>>>>>>> origin/main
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
