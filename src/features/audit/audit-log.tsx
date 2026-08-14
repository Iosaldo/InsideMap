"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ShieldAlert } from "lucide-react";
import { toast } from "sonner";

import { FacetFilter, FilterBar, SearchField } from "@/components/common/filter-bar";
import { CopyableCode } from "@/components/common/json-viewer";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { Avatar } from "@/components/ui/primitives";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableWrapper,
} from "@/components/ui/table";
import { useAuditEntries } from "@/hooks/use-insight-queries";
import { formatDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AuditStatus } from "@/types/organization";

const STATUS_OPTIONS: Array<{ value: AuditStatus; label: string; tone: "ok" | "warn" | "critical" }> = [
  { value: "success", label: "Success", tone: "ok" },
  { value: "denied", label: "Denied", tone: "warn" },
  { value: "failure", label: "Failure", tone: "critical" },
];

const PAGE_SIZE = 15;

export function AuditLog() {
  const [search, setSearch] = useState("");
  const [statuses, setStatuses] = useState<AuditStatus[]>([]);
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useAuditEntries({
    search,
    statuses,
    page,
    pageSize: PAGE_SIZE,
  });

  useEffect(() => {
    setPage(1);
  }, [search, statuses]);

  const entries = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = search !== "" || statuses.length > 0;

  return (
    <div className="space-y-3">
      <FilterBar
        hasFilters={hasFilters}
        onReset={() => {
          setSearch("");
          setStatuses([]);
        }}
        resultCount={total}
      >
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search actions, resources, actors…"
          className="w-full sm:w-72"
        />
        <FacetFilter
          label="Result"
          icon={ShieldAlert}
          options={STATUS_OPTIONS}
          selected={statuses}
          onChange={setStatuses}
        />
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={() =>
            toast.success("Export queued", {
              description: "A signed CSV of this filtered view will be available in Downloads.",
            })
          }
        >
          <Download />
          Export
        </Button>
      </FilterBar>

      {isLoading && (
        <Card>
          <TableSkeleton rows={10} columns={6} />
        </Card>
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      {!isLoading && entries.length === 0 && (
        <EmptyState
          title="No audit entries match"
          description="The audit log is append-only and retained for 400 days. Try widening the search."
        />
      )}

      {entries.length > 0 && (
        <Card className="overflow-hidden">
          <TableWrapper>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-36">Timestamp</TableHead>
                  <TableHead className="min-w-48">User</TableHead>
                  <TableHead className="min-w-44">Action</TableHead>
                  <TableHead className="min-w-52">Resource</TableHead>
                  <TableHead className="hidden lg:table-cell">IP</TableHead>
                  <TableHead className="hidden xl:table-cell">Location</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="whitespace-nowrap">
                      <time
                        dateTime={new Date(entry.timestamp).toISOString()}
                        className="text-muted-foreground"
                      >
                        {formatDate(entry.timestamp)}
                        <span className="ml-1.5 font-mono text-2xs text-faint-foreground">
                          {formatTime(entry.timestamp)}
                        </span>
                      </time>
                    </TableCell>

                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Avatar
                          initials={
                            entry.actorEmail === "system"
                              ? "OS"
                              : entry.actorName
                                  .split(" ")
                                  .map((part) => part[0])
                                  .join("")
                                  .slice(0, 2)
                                  .toUpperCase()
                          }
                          tone={entry.actorEmail === "system" ? 6 : 2}
                          size="sm"
                        />
                        <span className="min-w-0">
                          <span className="block truncate">{entry.actorName}</span>
                          <span className="block truncate font-mono text-2xs text-faint-foreground">
                            {entry.actorEmail}
                          </span>
                        </span>
                      </div>
                    </TableCell>

                    <TableCell>{entry.action}</TableCell>

                    <TableCell>
                      <span className="block truncate">{entry.resource}</span>
                      <Badge variant="outline" className="mt-0.5">
                        {entry.resourceType}
                      </Badge>
                    </TableCell>

                    <TableCell className="hidden lg:table-cell">
                      {entry.ip === "—" ? (
                        <span className="text-faint-foreground">—</span>
                      ) : (
                        <CopyableCode value={entry.ip} />
                      )}
                    </TableCell>

                    <TableCell className="hidden xl:table-cell text-muted-foreground">
                      {entry.location}
                    </TableCell>

                    <TableCell>
                      <InfoTooltip content={`Request ${entry.metadata.request_id} · ${entry.userAgent}`}>
                        <Badge
                          variant={
                            entry.status === "success"
                              ? "ok"
                              : entry.status === "denied"
                                ? "warn"
                                : "critical"
                          }
                          className={cn("cursor-help capitalize")}
                        >
                          {entry.status}
                        </Badge>
                      </InfoTooltip>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrapper>

          <div className="flex items-center justify-between gap-3 border-t border-border px-3 py-2">
            <span data-numeric className="text-2xs text-faint-foreground">
              Page {page} of {totalPages} · {total} entries
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                <ChevronLeft />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Next
                <ChevronRight />
              </Button>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
