"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";

import { DefinitionRow } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import { useUpdateIntegration } from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import { INTEGRATION_CATEGORIES } from "@/lib/api/integrations.api";
import { formatRelative } from "@/lib/format";
import type { Integration } from "@/types/organization";

interface SettingRow {
  key: string;
  value: string;
}

/**
 * What an integration is, and the two things about it that can be changed here.
 *
 * Everything shown comes from the integration already on screen — the list
 * response carries every field the detail endpoint would, so opening this costs
 * no request. What it cannot offer is anything about credentials: the signing
 * secret is returned once, at connection, and no read path can recover it.
 */
export function IntegrationConfigDialog({
  integration,
  open,
  onOpenChange,
}: {
  integration: Integration;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { now } = useAppState();
  const update = useUpdateIntegration();

  const [name, setName] = useState(integration.name);
  const [rows, setRows] = useState<SettingRow[]>(() => toRows(integration.settings));
  const [failure, setFailure] = useState<{ message: string; detail?: string } | null>(null);

  // Reset when the dialog opens, so a cancelled edit is not still sitting there
  // next time, and so a change made elsewhere is not overwritten by a stale draft.
  useEffect(() => {
    if (!open) return;
    setName(integration.name);
    setRows(toRows(integration.settings));
    setFailure(null);
  }, [open, integration.name, integration.settings]);

  const category = INTEGRATION_CATEGORIES.find((entry) => entry.key === integration.category);

  const trimmedName = name.trim();
  const settings = toSettings(rows);
  const nameChanged = trimmedName !== integration.name;
  const settingsChanged = !sameSettings(settings, integration.settings);
  const dirty = nameChanged || settingsChanged;
  const valid = trimmedName.length > 0;

  async function save() {
    if (update.isPending || !dirty || !valid) return;
    setFailure(null);

    try {
      // Only what changed, so the audit row names the fields somebody actually
      // touched rather than every field the form happens to hold.
      await update.mutateAsync({
        id: integration.id,
        patch: {
          ...(nameChanged ? { name: trimmedName } : {}),
          ...(settingsChanged ? { settings } : {}),
        },
      });
      toast.success(`${trimmedName} updated`);
      onOpenChange(false);
    } catch (error) {
      // Reported here rather than as a toast: the dialog is where the person is
      // looking, and it stays open so they can fix what was rejected.
      setFailure({
        message: error instanceof ApiError ? error.message : "That change could not be saved.",
        detail: error instanceof ApiError ? (error.detail ?? undefined) : undefined,
      });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (update.isPending) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <div className="border-b border-border p-4">
          <DialogTitle>{integration.name}</DialogTitle>
          <DialogDescription className="mt-1">
            {integration.description || "No description recorded for this connector."}
          </DialogDescription>
        </div>

        <div className="max-h-[60vh] space-y-5 overflow-y-auto p-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            <DefinitionRow label="Vendor" align="stack">
              <span data-numeric className="text-xs">
                {integration.vendor}
              </span>
            </DefinitionRow>
            <DefinitionRow label="Category" align="stack">
              <span className="text-xs">{category?.label ?? integration.category}</span>
            </DefinitionRow>
            {/*
              State and health are shown together because they answer different
              questions: state is what somebody configured, health is what the
              deliveries actually show. When they disagree, that gap is the point.
            */}
            <DefinitionRow label="Configured state" align="stack">
              <span className="text-xs capitalize">{integration.state}</span>
            </DefinitionRow>
            <DefinitionRow label="Observed health" align="stack">
              <StatusBadge status={integration.health} />
            </DefinitionRow>
            {integration.resourceLabel && (
              <DefinitionRow
                label={integration.resourceLabel}
                align="stack"
                className="capitalize"
              >
                <span data-numeric className="text-xs normal-case">
                  {integration.externalId ?? "Not chosen yet"}
                </span>
              </DefinitionRow>
            )}
            <DefinitionRow label="Connected" align="stack">
              <span className="text-xs">
                {integration.connectedAt === null
                  ? "Never"
                  : formatRelative(integration.connectedAt, now)}
              </span>
            </DefinitionRow>
            <DefinitionRow label="Last event" align="stack">
              <span className="text-xs">
                {integration.lastEventAt === null
                  ? "Nothing delivered yet"
                  : formatRelative(integration.lastEventAt, now)}
              </span>
            </DefinitionRow>
            <DefinitionRow label="Last pull" align="stack">
              <span className="text-xs">
                {integration.lastSyncAt === null
                  ? "Never"
                  : formatRelative(integration.lastSyncAt, now)}
              </span>
            </DefinitionRow>
            <DefinitionRow label="Auth" align="stack">
              <span className="text-xs capitalize">{integration.authType.replace("_", " ")}</span>
            </DefinitionRow>
          </dl>

          {integration.mappedProcesses.length > 0 && (
            <div>
              <p className="eyebrow mb-1.5">Feeds</p>
              <ul className="flex flex-wrap gap-1">
                {integration.mappedProcesses.map((process) => (
                  <li key={process}>
                    <Badge variant="outline">{process}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-1.5 border-t border-border pt-4">
            <label className="eyebrow" htmlFor="integration-name">
              Display name
            </label>
            <Input
              id="integration-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              disabled={update.isPending}
            />
            <p className="text-2xs text-muted-foreground">
              What this source is called in InsideMap. The vendor it reads from does not change.
            </p>
          </div>

          <div className="space-y-2">
            <p className="eyebrow">Settings</p>

            {rows.length === 0 && (
              <p className="text-2xs text-muted-foreground">
                Nothing recorded. Add the details you want kept next to this source — an
                environment, a region, an owning team.
              </p>
            )}

            {rows.map((row, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  aria-label={`Setting ${index + 1} key`}
                  placeholder="key"
                  value={row.key}
                  maxLength={64}
                  disabled={update.isPending}
                  onChange={(event) => setRows(replace(rows, index, { key: event.target.value }))}
                  className="w-2/5"
                />
                <Input
                  aria-label={`Setting ${index + 1} value`}
                  placeholder="value"
                  value={row.value}
                  maxLength={500}
                  disabled={update.isPending}
                  onChange={(event) => setRows(replace(rows, index, { value: event.target.value }))}
                />
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Remove setting ${row.key || index + 1}`}
                  disabled={update.isPending}
                  onClick={() => setRows(rows.filter((_, at) => at !== index))}
                >
                  <X />
                </Button>
              </div>
            ))}

            <Button
              variant="secondary"
              size="xs"
              disabled={update.isPending || rows.length >= 50}
              onClick={() => setRows([...rows, { key: "", value: "" }])}
            >
              <Plus />
              Add setting
            </Button>
          </div>

          {failure && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {failure.message}
                {failure.detail && <span className="mt-0.5 block opacity-80">{failure.detail}</span>}
              </span>
            </p>
          )}
        </div>

        {/*
          Said plainly, because the absence of these controls is otherwise read
          as a missing screen rather than a deliberate boundary.
        */}
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
          <p className="min-w-40 flex-1 text-2xs text-muted-foreground">
            Scopes and payload signing are configured at the provider. The signing secret cannot be
            read back — replacing it means rotating the credential.
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={update.isPending}
          >
            Cancel
          </Button>
          <Button size="sm" onClick={save} disabled={update.isPending || !dirty || !valid}>
            {update.isPending && <Loader2 className="animate-spin" />}
            {update.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* The three below are exported for `integration-config-dialog.test.ts`, which
   is where the round trip that must not rewrite anything is actually asserted. */

function replace(rows: SettingRow[], index: number, patch: Partial<SettingRow>): SettingRow[] {
  return rows.map((row, at) => (at === index ? { ...row, ...patch } : row));
}

export function toRows(settings: Record<string, unknown>): SettingRow[] {
  return Object.entries(settings).map(([key, value]) => ({ key, value: String(value ?? "") }));
}

/** Rows with no key are a half-typed line, not a setting to store. */
export function toSettings(rows: SettingRow[]): Record<string, unknown> {
  return Object.fromEntries(
    rows
      .filter((row) => row.key.trim().length > 0)
      .map((row) => [row.key.trim(), parseValue(row.value)]),
  );
}

/**
 * A text field is the only input, so what it holds has to be read back into the
 * type it went in as — otherwise saving a form nobody edited would rewrite every
 * number as a string.
 *
 * ponytail: no way to store the literal string "3"; add a type selector per row
 * if a provider ever needs one.
 */
function parseValue(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return raw;
}

export function sameSettings(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.is(a[key], b[key]));
}
