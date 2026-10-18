"use client";

import { Download, GitCompareArrows, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { PageHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import { queryKeys } from "@/lib/api/query-keys";
import { TIME_RANGES } from "@/lib/constants";
import { formatDateTime } from "@/lib/format";

/** Greets by the reference clock's hour, not the visitor's — every viewer of a
 *  shared dashboard should read the same "morning" the data was captured in. */
function greetingForHour(timestamp: number) {
  const hour = new Date(timestamp).getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function DashboardHeader() {
  const { timeRange, compareEnabled, toggleCompare, now, environment } = useAppState();
  const queryClient = useQueryClient();

  return (
    <PageHeader
      title={`${greetingForHour(now)}. Here's what changed in your operation.`}
      subtitle="Understand what is happening before it becomes a problem."
      meta={
        <>
          <Badge variant="outline" className="capitalize">
            {environment}
          </Badge>
          <Badge variant="outline">{TIME_RANGES[timeRange].label}</Badge>
          {compareEnabled && (
            <Badge variant="primary" className="gap-1">
              <GitCompareArrows className="size-2.5" />
              Comparing previous period
            </Badge>
          )}
          <span className="text-2xs text-faint-foreground">
            Data as of {formatDateTime(now)} UTC
          </span>
        </>
      }
      actions={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.overview.dashboard() });
              toast.success("Refreshing", { description: "Pulling the latest dashboard snapshot." });
            }}
          >
            <RefreshCw />
            Refresh
          </Button>

          <Button variant={compareEnabled ? "secondary" : "outline"} size="sm" onClick={toggleCompare}>
            <GitCompareArrows />
            Compare
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="default" size="sm">
                <Download />
                Export report
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56">
              <DropdownMenuLabel>Export current view</DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={() =>
                  toast.success("Report queued", {
                    description: "A PDF summary of this window will be emailed when it is ready.",
                  })
                }
              >
                PDF summary
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  toast.success("Export queued", {
                    description: "Raw metrics for this window will be available in Downloads shortly.",
                  })
                }
              >
                CSV · raw metrics
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled>Schedule recurring report…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    />
  );
}
