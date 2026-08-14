"use client";

import { useEffect } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { ErrorState } from "@/components/common/states";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // In a real deployment this is where the error reaches the reporting
    // pipeline. Logging it at least keeps the digest recoverable in support.
    console.error("Unhandled error in application route", error);
  }, [error]);

  return (
    <PageContainer>
      <ErrorState error={error} onRetry={reset} />
      {error.digest && (
        <p className="mt-3 text-center font-mono text-2xs text-faint-foreground">
          Reference: {error.digest}
        </p>
      )}
    </PageContainer>
  );
}
