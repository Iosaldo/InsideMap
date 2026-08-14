"use client";

import * as React from "react";
import { Check, ListFilter, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlays";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export interface FilterOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional swatch, used to carry status colour into the filter itself. */
  tone?: "ok" | "warn" | "critical" | "unknown" | "info" | "forecast";
  count?: number;
}

const TONE_CLASS = {
  ok: "bg-ok",
  warn: "bg-warn",
  critical: "bg-critical",
  unknown: "bg-unknown",
  info: "bg-info",
  forecast: "bg-forecast",
} as const;

/** Multi-select facet with a searchable list. The workhorse of every list page. */
export function FacetFilter<T extends string>({
  label,
  options,
  selected,
  onChange,
  icon: Icon = ListFilter,
  searchable = true,
  align = "start",
}: {
  label: string;
  options: FilterOption<T>[];
  selected: T[];
  onChange: (values: T[]) => void;
  icon?: React.ComponentType<{ className?: string }>;
  searchable?: boolean;
  align?: "start" | "end";
}) {
  const [open, setOpen] = React.useState(false);
  const selectedSet = new Set(selected);

  const toggle = (value: T) => {
    onChange(selectedSet.has(value) ? selected.filter((v) => v !== value) : [...selected, value]);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn("gap-1.5 border-dashed", selected.length > 0 && "border-solid border-border-strong")}
        >
          <Icon className="size-3.5 text-muted-foreground" />
          {label}
          {selected.length > 0 && (
            <>
              <span className="mx-0.5 h-3 w-px bg-border" />
              <span data-numeric className="text-primary">
                {selected.length}
              </span>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-0" align={align}>
        <Command>
          {searchable && options.length > 7 && (
            <CommandInput placeholder={`Filter ${label.toLowerCase()}…`} />
          )}
          <CommandList>
            <CommandEmpty>No matches.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const isSelected = selectedSet.has(option.value);
                return (
                  <CommandItem key={option.value} value={option.label} onSelect={() => toggle(option.value)}>
                    <span
                      className={cn(
                        "flex size-3.5 items-center justify-center rounded-[3px] border transition-colors",
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border-strong",
                      )}
                    >
                      {isSelected && <Check className="size-2.5" strokeWidth={3.5} />}
                    </span>
                    {option.tone && (
                      <span className={cn("size-1.5 shrink-0 rounded-full", TONE_CLASS[option.tone])} />
                    )}
                    <span className="truncate">{option.label}</span>
                    {option.count != null && (
                      <span data-numeric className="ml-auto text-2xs text-faint-foreground">
                        {option.count}
                      </span>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
          {selected.length > 0 && (
            <div className="border-t border-border p-1">
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-center text-xs"
                onClick={() => onChange([])}
              >
                Clear
              </Button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder = "Search…",
  className,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint-foreground" />
      <Input
        value={value}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="pl-8 pr-7"
        aria-label={placeholder}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

export function FilterBar({
  children,
  className,
  resultCount,
  totalCount,
  onReset,
  hasFilters,
}: {
  children: React.ReactNode;
  className?: string;
  resultCount?: number;
  totalCount?: number;
  onReset?: () => void;
  hasFilters?: boolean;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {children}
      {hasFilters && onReset && (
        <Button variant="ghost" size="sm" onClick={onReset} className="text-muted-foreground">
          <X />
          Reset
        </Button>
      )}
      {resultCount != null && (
        <span data-numeric className="ml-auto shrink-0 text-2xs text-faint-foreground">
          {totalCount != null && resultCount !== totalCount ? (
            <>
              <span className="text-muted-foreground">{resultCount.toLocaleString("en-GB")}</span> of{" "}
              {totalCount.toLocaleString("en-GB")}
            </>
          ) : (
            <>{resultCount.toLocaleString("en-GB")} results</>
          )}
        </span>
      )}
    </div>
  );
}

/** Removable chip summarising an applied filter. */
export function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Badge variant="outline" className="gap-1 py-0.5 pr-1">
      {label}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove filter ${label}`}
        className="rounded-sm p-px transition-colors hover:bg-accent hover:text-foreground"
      >
        <X className="size-2.5" />
      </button>
    </Badge>
  );
}
