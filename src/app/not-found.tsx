import Link from "next/link";
import { Compass } from "lucide-react";

import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-grid px-6 text-center">
      <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground">
        <Compass className="size-4" />
      </div>
      <div className="max-w-md space-y-1.5">
        <p className="text-sm font-semibold">This page does not exist</p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          The resource may have been removed, or the id in the URL may be from a different workspace.
          Search from the command palette with ⌘K to find it.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" asChild>
          <Link href="/dashboard">Back to overview</Link>
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link href="/signals">View signals</Link>
        </Button>
      </div>
    </main>
  );
}
