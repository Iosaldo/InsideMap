"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Archive,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  KeyRound,
  Loader2,
  Search,
  ShieldCheck,
  Trash2,
  Webhook,
} from "lucide-react";

import { WebhookDialog } from "./webhook-dialog";
import { CopyableCode } from "@/components/common/json-viewer";
import { DefinitionRow, SectionHeader } from "@/components/common/page-header";
import { CardSkeleton, EmptyState, ErrorState, RowSkeleton } from "@/components/common/states";
// Aliased: `Webhook` is already the lucide icon imported above.
import type { Webhook as WebhookTarget } from "@/types/organization";
import { Can } from "@/components/common/can";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { Label, Separator, Switch } from "@/components/ui/primitives";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/overlays";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useAppState } from "@/hooks/use-app-state";
import {
  useApiKeys,
  useBilling,
  useCurrentUser,
  useSettings,
  useUpdateSettings,
  useWebhooks,
  useDeleteWebhook,
  useBeginMfaEnrolment,
  useConfirmMfaEnrolment,
  useDisableMfa,
} from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import * as billingApi from "@/lib/api/billing.api";
import { DATA_REGIONS } from "@/lib/constants";
import { formatDate, formatNumber, formatPercent, formatRelative } from "@/lib/format";
import { isExternalHref, PLAN_CATALOGUE, planById, planCtaHref } from "@/lib/plans";
import { isOtpauthUrl, isSafeHttpUrl } from "@/lib/safe-url";
import { PlanBadge, SubscriptionStatusBadge, UpgradePrompt, UsageBar } from "@/components/billing/entitlements";
import { cn } from "@/lib/utils";

/* --------------------------------------------------------------- general -- */

export function GeneralSettings() {
  /**
   * The workspace comes from the session, like the sidebar's.
   *
   * Finding it in a list needed an id to match, and the one this read came from
   * app state, where it was hardcoded to a mock organization — so it matched
   * nothing a real tenant owned and this whole panel rendered blank.
   */
  const { data: user } = useCurrentUser();
  const organization = user?.organization ?? null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Organization</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 p-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="org-name">Display name</Label>
            <Input id="org-name" defaultValue={organization?.name ?? ""} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-slug">Workspace slug</Label>
            <Input id="org-slug" defaultValue={organization?.slug ?? ""} />
            <p className="text-2xs text-faint-foreground">
              Used in URLs and API paths. Changing it breaks existing integrations.
            </p>
          </div>
          <DataRegionField region={organization?.region ?? ""} loading={!user} />
          <div className="space-y-1.5">
            <Label htmlFor="org-plan">Plan</Label>
            <Input id="org-plan" defaultValue={organization?.plan ?? ""} disabled />
            <p className="text-2xs text-faint-foreground">
              Usage and comparison live under{" "}
              <Link href="/settings/billing" className="text-foreground underline-offset-2 hover:underline">
                Billing
              </Link>
              .
            </p>
          </div>
        </CardContent>
        <div className="flex justify-end gap-2 border-t border-border px-4 py-2.5">
          <Button variant="ghost" size="sm" disabled>
            Discard
          </Button>
          <Button size="sm" disabled title="Organization settings are not available in the API yet">
            Save changes
          </Button>
        </div>
      </Card>

      <DataRetentionCard />
    </div>
  );
}

function DataRegionField({ region, loading }: { region: string; loading: boolean }) {
  const [open, setOpen] = useState(false);
  const options =
    region && !DATA_REGIONS.some((option) => option.value === region)
      ? [...DATA_REGIONS, { value: region, label: region }]
      : DATA_REGIONS;
  const current = options.find((option) => option.value === region);

  return (
    <div className="space-y-1.5">
      <Label htmlFor="org-region">Data region</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id="org-region"
            type="button"
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-md border border-input bg-surface-inset px-2.5 text-[0.8125rem] outline-none transition-colors",
              "hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1",
            )}
          >
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left">
              {current?.label ?? (loading ? "Loading…" : region || "Not set")}
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
          <Command>
            <CommandInput placeholder="Search regions…" />
            <CommandList className="max-h-64">
              <CommandEmpty>No regions match.</CommandEmpty>
              <CommandGroup>
                {options.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={`${option.label} ${option.value}`}
                    onSelect={() => setOpen(false)}
                  >
                    <Check
                      className={cn(
                        "size-3.5 shrink-0",
                        option.value === region ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    <span className="shrink-0 font-mono text-2xs text-faint-foreground">{option.value}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <p className="text-2xs text-faint-foreground">
        Where this workspace stores data. It is set at signup and is not changed
        from here.
      </p>
    </div>
  );
}

function DataRetentionCard() {
  const [eventRetention, setEventRetention] = useState("90");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Data retention</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-4">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Shorter retention lowers storage cost but limits how far back a baseline can be computed.
          Detection quality degrades below 30 days because seasonal patterns can no longer be separated
          from anomalies.
        </p>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="retention-events">Raw events</Label>
            <Select value={eventRetention} onValueChange={setEventRetention}>
              <SelectTrigger id="retention-events">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="14">14 days</SelectItem>
                <SelectItem value="30">30 days</SelectItem>
                <SelectItem value="90">90 days</SelectItem>
                <SelectItem value="365">365 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="retention-metrics">Aggregated metrics</Label>
            <Select defaultValue="730">
              <SelectTrigger id="retention-metrics">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="365">365 days</SelectItem>
                <SelectItem value="730">2 years</SelectItem>
                <SelectItem value="1825">5 years</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="retention-audit">Audit log</Label>
            <Input id="retention-audit" value="400 days" disabled />
            <p className="text-2xs text-faint-foreground">Fixed by compliance policy.</p>
          </div>
        </div>

        {Number(eventRetention) < 30 && (
          <div className="flex items-start gap-2 rounded-md border border-warn-border bg-warn-bg px-3 py-2 text-2xs text-warn">
            <AlertTriangle className="mt-px size-3 shrink-0" />
            <span>
              Below 30 days, weekly seasonality cannot be modelled. Expect more false positives on
              behaviour-change detectors.
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------- security -- */

export function SecuritySettings() {
  return (
    <div className="space-y-4">
      <SessionTimeoutCard />
      <RetentionCard />
      <PersonalMfaCard />
      <RequireMfaCard />
      <IpAllowlistCard />

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-3.5 text-faint-foreground" />
            <CardTitle>Not yet available</CardTitle>
          </div>
          <span className="text-2xs text-faint-foreground">Shown for transparency</span>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          <ToggleRow
            title="Enforce SSO"
            description="Connect your organization's identity provider with SAML SSO. Not built yet."
          />
          <div className="px-4 py-3">
            <UpgradePrompt feature="SSO" requiredPlan="enterprise" />
          </div>
        </CardContent>
      </Card>

      <ApiKeysCard />
      <WebhooksCard />
    </div>
  );
}

/**
 * Idle timeout, from the organization's `enforced` list.
 *
 * The API names what it actually honours. This card and Require MFA both
 * render from that list, so a setting that stops being enforced disappears
 * from looking like a working control.
 */
function SessionTimeoutCard() {
  const { data, isLoading, error, refetch } = useSettings();
  const update = useUpdateSettings();
  const [draft, setDraft] = useState<string>("");

  const enforced = data?.enforced.includes("sessionIdleMinutes") ?? false;
  const current = data?.sessionIdleMinutes;
  const value = draft === "" ? String(current ?? "") : draft;
  const parsed = Number(value);
  const invalid = !Number.isFinite(parsed) || parsed < 5 || parsed > 60 * 24 * 30;
  const changed = current !== undefined && parsed !== current;

  if (isLoading) return <CardSkeleton height={160} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-3.5 text-ok" />
          <CardTitle>Session timeout</CardTitle>
        </div>
        <span className="text-2xs text-ok">Enforced</span>
      </CardHeader>

      <CardContent className="space-y-3 p-4">
        <p className="max-w-prose text-2xs leading-relaxed text-muted-foreground">
          A session unused for longer than this is refused at its next refresh
          and revoked. Somebody who leaves a tab open over a weekend signs in
          again on Monday.
        </p>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="session-idle">Idle minutes</Label>
            <Input
              id="session-idle"
              type="number"
              min={5}
              max={60 * 24 * 30}
              value={value}
              onChange={(event) => setDraft(event.target.value)}
              aria-invalid={invalid}
              className="w-32"
              disabled={!enforced}
            />
          </div>

          <Can permission="security.manage">
            <Button
              size="sm"
              disabled={!changed || invalid || update.isPending}
              onClick={() =>
                update.mutate(
                  { sessionIdleMinutes: parsed },
                  {
                    onSuccess: () => {
                      setDraft("");
                      toast.success("Session timeout updated");
                    },
                    onError: (mutationError) =>
                      toast.error("Not saved", {
                        description:
                          mutationError instanceof ApiError
                            ? (mutationError.detail ?? mutationError.message)
                            : undefined,
                      }),
                  },
                )
              }
            >
              {update.isPending && <Loader2 className="animate-spin" />}
              {update.isPending ? "Saving…" : "Save"}
            </Button>
          </Can>
        </div>

        {invalid && (
          <p className="text-2xs text-critical">Between 5 minutes and 30 days.</p>
        )}
      </CardContent>
    </Card>
  );
}

function RetentionCard() {
  const { data, isLoading, error, refetch } = useSettings();
  const update = useUpdateSettings();
  const [eventDraft, setEventDraft] = useState("");
  const [signalDraft, setSignalDraft] = useState("");

  const enforcedEvents = data?.enforced.includes("eventRetentionDays") ?? false;
  const enforcedSignals = data?.enforced.includes("signalRetentionDays") ?? false;
  const eventCap = data?.entitlements.eventRetentionDays ?? 30;
  const signalCap = data?.entitlements.signalRetentionDays ?? 90;

  const eventCurrent = data?.eventRetentionDays;
  const signalCurrent = data?.signalRetentionDays;
  const eventValue = eventDraft === "" ? String(eventCurrent ?? "") : eventDraft;
  const signalValue = signalDraft === "" ? String(signalCurrent ?? "") : signalDraft;
  const eventParsed = Number(eventValue);
  const signalParsed = Number(signalValue);
  const eventInvalid = !Number.isFinite(eventParsed) || eventParsed < 1 || eventParsed > eventCap;
  const signalInvalid =
    !Number.isFinite(signalParsed) || signalParsed < 1 || signalParsed > signalCap;
  const eventChanged = eventCurrent !== undefined && eventParsed !== eventCurrent;
  const signalChanged = signalCurrent !== undefined && signalParsed !== signalCurrent;

  if (isLoading) return <CardSkeleton height={200} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Archive className="size-3.5 text-ok" />
          <CardTitle>Data retention</CardTitle>
        </div>
        <span className="text-2xs text-ok">Enforced</span>
      </CardHeader>

      <CardContent className="space-y-3 p-4">
        <p className="max-w-prose text-2xs leading-relaxed text-muted-foreground">
          Events and signals older than these windows are deleted. Audit history
          is not covered — it has a longer floor that cannot be shortened here.
          Caps come from the {data.entitlements.plan} plan.
        </p>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="event-retention">Event days</Label>
            <Input
              id="event-retention"
              type="number"
              min={1}
              max={eventCap}
              value={eventValue}
              onChange={(event) => setEventDraft(event.target.value)}
              aria-invalid={eventInvalid}
              className="w-32"
              disabled={!enforcedEvents}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="signal-retention">Signal days</Label>
            <Input
              id="signal-retention"
              type="number"
              min={1}
              max={signalCap}
              value={signalValue}
              onChange={(event) => setSignalDraft(event.target.value)}
              aria-invalid={signalInvalid}
              className="w-32"
              disabled={!enforcedSignals}
            />
          </div>

          <Can permission="security.manage">
            <Button
              size="sm"
              disabled={
                (!eventChanged && !signalChanged) ||
                eventInvalid ||
                signalInvalid ||
                update.isPending
              }
              onClick={() =>
                update.mutate(
                  {
                    ...(eventChanged ? { eventRetentionDays: eventParsed } : {}),
                    ...(signalChanged ? { signalRetentionDays: signalParsed } : {}),
                  },
                  {
                    onSuccess: () => {
                      setEventDraft("");
                      setSignalDraft("");
                      toast.success("Retention updated");
                    },
                    onError: (mutationError) =>
                      toast.error("Not saved", {
                        description:
                          mutationError instanceof ApiError
                            ? (mutationError.detail ?? mutationError.message)
                            : undefined,
                      }),
                  },
                )
              }
            >
              {update.isPending && <Loader2 className="animate-spin" />}
              {update.isPending ? "Saving…" : "Save"}
            </Button>
          </Can>
        </div>

        {(eventInvalid || signalInvalid) && (
          <p className="text-2xs text-critical">
            Events 1–{eventCap} days, signals 1–{signalCap} days.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function PersonalMfaCard() {
  const { data: user } = useCurrentUser();
  const begin = useBeginMfaEnrolment();
  const confirm = useConfirmMfaEnrolment();
  const disable = useDisableMfa();

  const [secret, setSecret] = useState<string | null>(null);
  const [otpauthUrl, setOtpauthUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState("");

  const enabled = user?.mfaEnabled ?? false;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className={`size-3.5 ${enabled ? "text-ok" : "text-muted-foreground"}`} />
          <CardTitle>Authenticator app</CardTitle>
        </div>
        <span className={`text-2xs ${enabled ? "text-ok" : "text-faint-foreground"}`}>
          {enabled ? "Enabled on this account" : "Not configured"}
        </span>
      </CardHeader>

      <CardContent className="space-y-3 p-4">
        <p className="max-w-prose text-2xs leading-relaxed text-muted-foreground">
          A TOTP code from an authenticator app, plus one-time backup codes. Email
          is not a second factor here — there is still no mail delivery.
        </p>

        {backupCodes && (
          <div className="space-y-2 rounded-md border border-ok-border bg-ok-bg/40 p-3">
            <p className="text-2xs font-medium">Save these backup codes. They will not be shown again.</p>
            <ul className="grid grid-cols-2 gap-1.5 font-mono text-2xs">
              {backupCodes.map((backup) => (
                <li key={backup}>{backup}</li>
              ))}
            </ul>
            <Button size="xs" variant="outline" onClick={() => setBackupCodes(null)}>
              Done
            </Button>
          </div>
        )}

        {!enabled && !secret && (
          <Button
            size="sm"
            disabled={begin.isPending}
            onClick={() =>
              begin.mutate(undefined, {
                onSuccess: (data) => {
                  setSecret(data.secret);
                  setOtpauthUrl(data.otpauthUrl);
                },
                onError: (error) =>
                  toast.error("Enrolment did not start", {
                    description: error instanceof ApiError ? (error.detail ?? error.message) : undefined,
                  }),
              })
            }
          >
            {begin.isPending ? <Loader2 className="animate-spin" /> : null}
            Set up authenticator
          </Button>
        )}

        {!enabled && secret && otpauthUrl && (
          <div className="space-y-3">
            <p className="break-all font-mono text-2xs tracking-wider">{secret.match(/.{1,4}/g)?.join(" ")}</p>
            <CopyableCode value={secret} />
            {isOtpauthUrl(otpauthUrl) && (
              <a href={otpauthUrl} className="block text-2xs font-medium text-primary hover:underline">
                Open in authenticator
              </a>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="mfa-confirm">Code from the app</Label>
                <Input
                  id="mfa-confirm"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  className="w-40 tracking-[0.2em]"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                />
              </div>
              <Button
                size="sm"
                disabled={confirm.isPending || code.trim().length < 6}
                onClick={() =>
                  confirm.mutate(code, {
                    onSuccess: (data) => {
                      setSecret(null);
                      setOtpauthUrl(null);
                      setCode("");
                      setBackupCodes(data.backupCodes);
                      toast.success("Authenticator enabled");
                    },
                    onError: (error) =>
                      toast.error("Code not accepted", {
                        description: error instanceof ApiError ? (error.detail ?? error.message) : undefined,
                      }),
                  })
                }
              >
                Confirm
              </Button>
            </div>
          </div>
        )}

        {enabled && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="mfa-disable">Code to disable</Label>
              <Input
                id="mfa-disable"
                value={disableCode}
                onChange={(event) => setDisableCode(event.target.value)}
                className="w-40 tracking-[0.2em]"
                autoComplete="one-time-code"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={disable.isPending || disableCode.trim().length === 0}
              onClick={() =>
                disable.mutate(disableCode, {
                  onSuccess: () => {
                    setDisableCode("");
                    toast.success("Authenticator removed");
                  },
                  onError: (error) =>
                    toast.error("Not disabled", {
                      description: error instanceof ApiError ? (error.detail ?? error.message) : undefined,
                    }),
                })
              }
            >
              Disable
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RequireMfaCard() {
  const { data, isLoading, error, refetch } = useSettings();
  const update = useUpdateSettings();
  const { data: user } = useCurrentUser();

  const enforced = data?.enforced.includes("requireMfa") ?? false;
  const required = data?.requireMfa ?? false;

  if (isLoading) return <CardSkeleton height={140} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className={`size-3.5 ${enforced ? "text-ok" : "text-faint-foreground"}`} />
          <CardTitle>Require multi-factor authentication</CardTitle>
        </div>
        <span className={`text-2xs ${enforced ? "text-ok" : "text-faint-foreground"}`}>
          {enforced ? "Enforced at sign-in" : "Not enforced"}
        </span>
      </CardHeader>

      <CardContent className="flex items-start justify-between gap-4 p-4">
        <p className="max-w-prose text-2xs leading-relaxed text-muted-foreground">
          Members without a second factor must enrol one after their password,
          before a session is issued. Turning this on signs out anyone in this
          organization who has not enrolled. You must have MFA on your own
          account first.
        </p>
        <Can permission="security.manage">
          <Switch
            checked={required}
            disabled={!enforced || update.isPending || (!user?.mfaEnabled && !required)}
            aria-label="Require multi-factor authentication"
            onCheckedChange={(checked) =>
              update.mutate(
                { requireMfa: checked },
                {
                  onSuccess: () =>
                    toast.success(checked ? "MFA is now required" : "MFA is no longer required"),
                  onError: (mutationError) =>
                    toast.error("Not saved", {
                      description:
                        mutationError instanceof ApiError
                          ? (mutationError.detail ?? mutationError.message)
                          : undefined,
                    }),
                },
              )
            }
          />
        </Can>
      </CardContent>
    </Card>
  );
}

function IpAllowlistCard() {
  const { data, isLoading, error, refetch } = useSettings();
  const update = useUpdateSettings();
  const [draft, setDraft] = useState("");

  const enforced = data?.enforced.includes("allowedCidrs") ?? false;
  const current = data?.allowedCidrs ?? [];
  const value = draft === "" ? current.join("\n") : draft;
  const parsed = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const changed = draft !== "" && parsed.join("\n") !== current.join("\n");

  if (isLoading) return <CardSkeleton height={180} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className={`size-3.5 ${enforced ? "text-ok" : "text-faint-foreground"}`} />
          <CardTitle>IP allowlist</CardTitle>
        </div>
        <span className={`text-2xs ${enforced ? "text-ok" : "text-faint-foreground"}`}>
          {enforced ? "Enforced on sessions and API keys" : "Not enforced"}
        </span>
      </CardHeader>

      <CardContent className="space-y-3 p-4">
        <p className="max-w-prose text-2xs leading-relaxed text-muted-foreground">
          Console sessions and first-party API keys must come from one of these
          CIDR ranges. An empty list is unrestricted. Inbound provider webhooks
          are never checked against this list — they arrive from the provider&apos;s
          own addresses.
        </p>

        <div className="space-y-1.5">
          <Label htmlFor="allowed-cidrs">CIDR ranges</Label>
          <Textarea
            id="allowed-cidrs"
            rows={4}
            value={value}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={"10.0.0.0/8\n203.0.113.4/32"}
            disabled={!enforced}
            className="font-mono text-2xs"
          />
        </div>

        <Can permission="security.manage">
          <Button
            size="sm"
            disabled={!changed || update.isPending}
            onClick={() =>
              update.mutate(
                { allowedCidrs: parsed },
                {
                  onSuccess: () => {
                    setDraft("");
                    toast.success(
                      parsed.length === 0 ? "IP allowlist cleared" : "IP allowlist updated",
                    );
                  },
                  onError: (mutationError) =>
                    toast.error("Not saved", {
                      description:
                        mutationError instanceof ApiError
                          ? (mutationError.detail ?? mutationError.message)
                          : undefined,
                    }),
                },
              )
            }
          >
            {update.isPending && <Loader2 className="animate-spin" />}
            {update.isPending ? "Saving…" : "Save"}
          </Button>
        </Can>
      </CardContent>
    </Card>
  );
}

function ToggleRow({
  title,
  description,
  defaultChecked,
  meta,
}: {
  title: string;
  description: string;
  defaultChecked?: boolean;
  meta?: string;
}) {
  const checked = Boolean(defaultChecked);

  return (
    <div className="flex items-start gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="text-xs font-medium">{title}</p>
          {meta && <Badge variant="outline">{meta}</Badge>}
        </div>
        <p className="mt-0.5 text-2xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <Switch
        checked={checked}
        disabled
        aria-label={title}
        className="mt-0.5"
      />
      <span className="sr-only">This setting is not available in the API yet.</span>
    </div>
  );
}

function ApiKeysCard() {
  const { now } = useAppState();
  const { data, isLoading, error, refetch } = useApiKeys();

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <KeyRound className="size-3.5 text-muted-foreground" />
          <CardTitle>API keys</CardTitle>
        </div>
        <Button
          size="xs"
          disabled
          title="API key creation is not available in the API yet"
        >
          Create key
        </Button>
      </CardHeader>

      {isLoading && <RowSkeleton rows={3} />}
      {error && <ErrorState error={error} onRetry={() => refetch()} compact className="m-4" />}

      {data && (
        <ul className="divide-y divide-border">
          {data.map((key) => {
            const expired = key.expiresAt != null && key.expiresAt < now;
            const unused = key.lastUsedAt == null;

            return (
              <li key={key.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-xs font-medium">{key.name}</p>
                    {expired && <Badge variant="critical">Expired</Badge>}
                    {unused && !expired && <Badge variant="warn">Never used</Badge>}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <CopyableCode value={`${key.prefix}••••••••••••`} />
                    <span className="text-2xs text-faint-foreground">
                      created {formatDate(key.createdAt)} by {key.prefix}
                    </span>
                  </div>
                </div>

                <div className="text-right">
                  <p className="eyebrow">Last used</p>
                  <p className="text-2xs text-muted-foreground">
                    {key.lastUsedAt ? formatRelative(key.lastUsedAt, now) : "Never"}
                  </p>
                </div>

                <ul className="hidden flex-wrap gap-1 lg:flex">
                  {key.scopes.map((scope) => (
                    <li key={scope}>
                      <Badge variant="outline" className="font-mono">
                        {scope}
                      </Badge>
                    </li>
                  ))}
                </ul>

                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled
                  aria-label={`Revoke ${key.name}`}
                  className="text-muted-foreground hover:text-critical"
                  title="API key revocation is not available in the API yet"
                >
                  <Trash2 />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function WebhooksCard() {
  const { now } = useAppState();
  const { data, isLoading } = useWebhooks();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<WebhookTarget | null>(null);
  const remove = useDeleteWebhook();

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Webhook className="size-3.5 text-muted-foreground" />
          <CardTitle>Webhooks</CardTitle>
        </div>
        <Can permission="integrations.manage">
          <Button size="xs" variant="secondary" onClick={() => setAdding(true)}>
            Add endpoint
          </Button>
        </Can>
      </CardHeader>

      {isLoading && <RowSkeleton rows={3} />}

      {data && data.length === 0 && (
        <EmptyState
          compact
          icon={Webhook}
          title="No webhook endpoints"
          description="Deliver signals to Slack, Teams or an HTTPS URL when they fire."
          className="m-4"
        />
      )}

      {data && data.length > 0 && (
        <ul className="divide-y divide-border">
          {data.map((webhook) => (
            <li key={webhook.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium">
                  {webhook.name || webhook.urlHost}
                  <span className="ml-2 font-normal capitalize text-faint-foreground">
                    {webhook.format}
                  </span>
                </p>
                {/* The path is elided: a Slack or Teams incoming-webhook URL is
                    itself the credential, so rendering it in full would put a
                    working secret on a settings screen. */}
                <p className="truncate font-mono text-2xs text-muted-foreground">
                  {webhook.urlHost}/…
                </p>
                <ul className="mt-1 flex flex-wrap gap-1">
                  {webhook.events.map((event) => (
                    <li key={event}>
                      <Badge variant="outline" className="font-mono">
                        {event}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="text-right">
                <p className="eyebrow">Success rate</p>
                {/* Derived from the two counters, and withheld entirely when the
                    webhook has never fired — 0% success for something that has
                    never been tried is a claim, not a measurement. */}
                {webhook.deliverySuccess + webhook.deliveryFailure === 0 ? (
                  <p className="text-xs font-medium text-faint-foreground">—</p>
                ) : (
                  <p
                    data-numeric
                    className={cn(
                      "text-xs font-medium",
                      successRateOf(webhook) < 95 ? "text-critical" : "text-ok",
                    )}
                  >
                    {successRateOf(webhook).toFixed(1)}%
                  </p>
                )}
              </div>

              <div className="text-right">
                <p className="eyebrow">Last delivery</p>
                <p className="text-2xs text-muted-foreground">
                  {webhook.lastDeliveryAt === null ? "—" : formatRelative(webhook.lastDeliveryAt, now)}
                </p>
              </div>

              <Badge
                variant={
                  webhook.state === "active" ? "ok" : webhook.state === "failing" ? "critical" : "outline"
                }
                className="capitalize"
              >
                {webhook.state}
              </Badge>

              <Can permission="integrations.manage">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Remove ${webhook.name || webhook.urlHost}`}
                  className="text-muted-foreground hover:text-critical"
                  onClick={() => setRemoving(webhook)}
                >
                  <Trash2 />
                </Button>
              </Can>
            </li>
          ))}
        </ul>
      )}

      <WebhookDialog open={adding} onOpenChange={setAdding} />

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name || "this endpoint"}?`}
        destructive
        confirmLabel="Remove endpoint"
        consequence={
          <>
            Signals stop being delivered here immediately. The URL is not stored
            anywhere you can read it back, so adding it again means fetching a
            new one from the provider.
            <span className="mt-2 block">
              To stop deliveries temporarily without losing the URL, pause it instead.
            </span>
          </>
        }
        onConfirm={async () => {
          if (!removing) return;
          await remove.mutateAsync(removing.id);
          toast.success("Endpoint removed");
        }}
      />
    </Card>
  );
}

/* --------------------------------------------------------------- billing -- */

export function BillingSettings() {
  return (
    <Can
      permission="billing.manage"
      fallback={
        <Card>
          <CardContent className="p-4">
            <p className="text-sm text-muted-foreground">
              Plan and usage are visible to the workspace owner.
            </p>
          </CardContent>
        </Card>
      }
    >
      <BillingPanel />
    </Can>
  );
}

function BillingPanel() {
  const { data, isLoading, error, refetch } = useBilling();
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [busy, setBusy] = useState<string | null>(null);

  if (isLoading) return <CardSkeleton height={280} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  const current = planById(data.subscription.plan);
  const usage = data.usage;
  const lastDay = usage.periodEnd - 1;
  const salesHref = planCtaHref("enterprise");
  const salesExternal = isExternalHref(salesHref);

  async function go(label: string, run: () => Promise<{ url?: string } | { subscription?: unknown } | void>) {
    setBusy(label);
    try {
      const result = await run();
      if (result && "url" in result && result.url) {
        if (!isSafeHttpUrl(result.url)) {
          toast.error("The billing provider returned an unusable URL.");
          return;
        }
        window.location.assign(result.url);
        return;
      }
      await refetch();
      toast.success("Subscription updated");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Billing request failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      {data.subscription.trialLabel && (
        <div className="rounded-md border border-border px-3 py-2 text-sm" role="status">
          {data.subscription.trialLabel}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Current plan</CardTitle>
          <div className="flex items-center gap-2">
            <PlanBadge plan={data.subscription.plan} />
            <SubscriptionStatusBadge
              status={data.subscription.status}
              writeAccess={data.subscription.writeAccess}
            />
          </div>
        </CardHeader>
        <CardContent className="p-4">
          <p className="mb-4 max-w-prose text-2xs leading-relaxed text-muted-foreground">
            Effective write limits follow {planById(data.subscription.effectivePlan).name}.
            Quota period {formatDate(usage.periodStart)} – {formatDate(lastDay)} (UTC month).
            Event usage is stored ingest, not operational health.
          </p>
          {data.subscription.currentPeriodEnd && (
            <p className="mb-4 text-2xs text-muted-foreground">
              Current period ends {formatDate(data.subscription.currentPeriodEnd)}
              {data.subscription.cancelAtPeriodEnd ? " · cancels at period end" : ""}.
            </p>
          )}
          <div className="space-y-3">
            <UsageBar label="Users" quota={usage.members} />
            <UsageBar label="Processes" quota={usage.processes} />
            <UsageBar label="Events" quota={usage.eventsThisMonth} />
            <UsageBar label="Integrations" quota={usage.integrations} />
            <UsageBar label="Simulations" quota={usage.simulationsThisMonth} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Change plan</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 p-4">
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={interval === "month" ? "default" : "outline"}
              onClick={() => setInterval("month")}
            >
              Monthly
            </Button>
            <Button
              size="sm"
              variant={interval === "year" ? "default" : "outline"}
              onClick={() => setInterval("year")}
            >
              Annual
            </Button>
          </div>
          <div className="grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2 xl:grid-cols-5">
            {PLAN_CATALOGUE.map((plan) => {
              const active = plan.id === current.id;
              return (
                <div key={plan.id} className={cn("bg-surface p-4", active && "bg-surface-inset")}>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold">{plan.name}</h3>
                    {active && <span className="text-2xs text-muted-foreground">Current</span>}
                  </div>
                  <p className="mt-1 text-2xs text-muted-foreground">
                    {interval === "year" && plan.yearlyLabel ? plan.yearlyLabel : plan.monthlyLabel}
                  </p>
                  {!active && plan.commercial === "selfServe" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={busy !== null}
                      onClick={() =>
                        void go(plan.id, () =>
                          billingApi.startCheckout({
                            plan: plan.id as "starter" | "growth" | "business",
                            interval,
                          }),
                        )
                      }
                    >
                      {busy === plan.id ? "Updating…" : "Change"}
                    </Button>
                  )}
                  {!active && plan.id === "free" && data.subscription.billingProvider === "stripe" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={busy !== null}
                      onClick={() => void go("free", () => billingApi.cancelSubscription(true))}
                    >
                      {busy === "free" ? "Updating…" : "Move to Free"}
                    </Button>
                  )}
                  {!active && plan.commercial === "contactSales" && (
                    <Button variant="outline" size="sm" className="mt-3" asChild>
                      <Link href={salesHref} {...(salesExternal ? { target: "_blank", rel: "noreferrer" } : {})}>
                        Contact Sales
                      </Link>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {!data.stripeConfigured && (
            <p className="text-2xs text-muted-foreground">
              Stripe is not configured in this environment, so Change cannot start a payment yet. Enterprise stays on Contact Sales.
            </p>
          )}
        </CardContent>
        <div className="flex flex-wrap gap-2 border-t border-border px-4 py-2.5">
          {data.subscription.billingProvider === "stripe" && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void go("portal", () => billingApi.openBillingPortal())}
            >
              Open billing portal
            </Button>
          )}
          {data.subscription.billingProvider === "stripe" &&
            !data.subscription.cancelAtPeriodEnd &&
            data.subscription.status !== "canceled" && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null}
                onClick={() => void go("cancel", () => billingApi.cancelSubscription(true))}
              >
                Cancel at period end
              </Button>
            )}
          {data.subscription.cancelAtPeriodEnd && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void go("reactivate", () => billingApi.reactivateSubscription())}
            >
              Reactivate
            </Button>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Billing history</CardTitle>
        </CardHeader>
        <CardContent className="p-4">
          {data.invoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">No invoices from the billing provider yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {data.invoices.map((invoice) => (
                <li key={invoice.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span data-numeric>
                    {(invoice.amountPaidCents / 100).toFixed(2)} {invoice.currency.toUpperCase()}
                  </span>
                  <span className="text-2xs text-muted-foreground">{invoice.status}</span>
                  {isSafeHttpUrl(invoice.hostedInvoiceUrl) && invoice.hostedInvoiceUrl && (
                    <a className="text-2xs underline-offset-4 hover:underline" href={invoice.hostedInvoiceUrl}>
                      Invoice
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ misc -- */

export function DangerZone() {
  return (
    <Card className="border-critical-border">
      <CardHeader className="border-critical-border">
        <CardTitle className="text-critical">Danger zone</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4">
        <SectionHeader
          as="h3"
          title="Delete this workspace"
          description="Removes every process, event, signal and audit record. This cannot be undone and support cannot recover it."
          actions={
            <Button
              variant="danger"
              size="sm"
              disabled
              title="Workspace deletion is not available in the API yet"
            >
              <Trash2 />
              Delete workspace
            </Button>
          }
        />
        <Separator />
        <SectionHeader
          as="h3"
          title="Export all data"
          description="A complete archive of events, processes, signals, recommendations and audit records."
          actions={
            <Button
              variant="outline"
              size="sm"
              disabled
              title="Data export is not available in the API yet"
            >
              <Copy />
              Request export
            </Button>
          }
        />
      </CardContent>
    </Card>
  );
}


/**
 * Delivery success as a percentage of attempts.
 *
 * Computed here rather than stored: the API keeps two counters because a stored
 * percentage cannot be updated concurrently without losing writes.
 */
function successRateOf(webhook: { deliverySuccess: number; deliveryFailure: number }): number {
  const attempts = webhook.deliverySuccess + webhook.deliveryFailure;
  return attempts === 0 ? 0 : (webhook.deliverySuccess / attempts) * 100;
}
