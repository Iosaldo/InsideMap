"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  CornerDownLeft,
  Loader2,
  type LucideIcon,
} from "lucide-react";

import { ALL_NAV_ITEMS } from "@/components/layout/navigation";
import { SeverityBadge } from "@/components/common/indicators";
import { StatusDot } from "@/components/common/status-indicator";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/overlays";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useHotkey } from "@/hooks/use-hotkey";
import { useSearch } from "@/hooks/use-insight-queries";
import { SEARCH_GROUP_LABEL, type SearchGroup } from "@/lib/api/search.api";
import { groupBy } from "@/lib/utils";

/**
 * The order groups appear in, mirroring `search.api.ts`.
 *
 * People are deliberately absent: the palette navigates to screens, and a
 * member is not one. The team page is reachable by its own name.
 */
const GROUP_ORDER: SearchGroup[] = [
  "processes",
  "signals",
  "recommendations",
  "simulations",
  "events",
  "integrations",
];

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 280);
  const { data: results, isFetching } = useSearch(debouncedQuery);
  const searching =
    query.trim().length > 0 && (query.trim() !== debouncedQuery.trim() || isFetching);

  // Reset between openings so the palette never resumes a stale search.
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const go = (href: string) => {
    onOpenChange(false);
    router.push(href);
  };

  const grouped = results ? groupBy(results, (result) => result.group) : ({} as Record<SearchGroup, typeof results>);
  const hasResults = (results?.length ?? 0) > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[18%] max-w-xl translate-y-0 overflow-hidden p-0" hideClose>
        <DialogTitle className="sr-only">Search InsideMap</DialogTitle>
        <DialogDescription className="sr-only">
          Search across processes, signals, recommendations, simulations, events and integrations.
        </DialogDescription>

        <Command shouldFilter={false} loop>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search processes, signals, recommendations, events…"
          />

          <CommandList>
            {query.trim() === "" ? (
              <CommandGroup heading="Go to">
                {ALL_NAV_ITEMS.map((item) => (
                  <CommandItem key={item.href} value={item.label} onSelect={() => go(item.href)}>
                    <NavIcon icon={item.icon} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.label}</span>
                      <span className="block truncate text-2xs text-faint-foreground">{item.description}</span>
                    </span>
                    <ArrowRight className="size-3 text-faint-foreground" />
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : (
              <>
                {!hasResults && !searching && (
                  <CommandEmpty>
                    Nothing matched <span className="font-medium text-foreground">{query}</span>. Try a process
                    name, a correlation id, or an event type.
                  </CommandEmpty>
                )}

                {searching && !hasResults && (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" />
                    Searching…
                  </div>
                )}

                {GROUP_ORDER.map((group) => {
                  const items = grouped[group];
                  if (!items?.length) return null;
                  return (
                    <CommandGroup key={group} heading={SEARCH_GROUP_LABEL[group]}>
                      {items.map((result) => (
                        <CommandItem key={result.id} value={result.id} onSelect={() => go(result.href)}>
                          {result.status ? (
                            <StatusDot status={result.status} />
                          ) : (
                            <span aria-hidden className="size-2 shrink-0 rounded-full bg-border-strong" />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{result.title}</span>
                            <span className="block truncate text-2xs text-faint-foreground">
                              {result.subtitle}
                            </span>
                          </span>
                          {result.severity && <SeverityBadge severity={result.severity} />}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  );
                })}
              </>
            )}
          </CommandList>

          <div className="flex items-center gap-3 border-t border-border bg-surface-sunken px-3 py-1.5 text-2xs text-faint-foreground">
            <span className="flex items-center gap-1">
              <CornerDownLeft className="size-2.5" /> open
            </span>
            <span className="flex items-center gap-1">↑↓ navigate</span>
            <CommandShortcut className="ml-auto">ESC</CommandShortcut>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function NavIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-3.5 shrink-0 text-faint-foreground" />;
}

/** Owns the ⌘K / Ctrl+K binding and the palette's open state. */
export function useCommandPalette() {
  const [open, setOpen] = useState(false);
  useHotkey("mod+k", () => setOpen((value) => !value), { allowInInputs: true });
  return { open, setOpen };
}
