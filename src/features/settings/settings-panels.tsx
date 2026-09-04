"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowUpRight,
  Copy,
  KeyRound,
  Loader2,
  ShieldCheck,
  Trash2,
  Webhook,
} from "lucide-react";

import { WebhookDialog } from "./webhook-dialog";
import { CopyableCode } from "@/components/common/json-viewer";
import { DefinitionRow, SectionHeader } from "@/components/common/page-header";
import { CardSkeleton, ErrorState, RowSkeleton } from "@/components/common/states";
// Aliased: `Webhook` is already the lucide icon imported above.
import type { Webhook as WebhookTarget } from "@/types/organization";
import { Can } from "@/components/common/can";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label, Separator, Switch } from "@/components/ui/primitives";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import {
  useApiKeys,
  useCurrentUser,
  useSettings,
  useUpdateSettings,
  useWebhooks,
  useDeleteWebhook,
} from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import { formatDate, formatRelative } from "@/lib/format";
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
          <div className="space-y-1.5">
            <Label htmlFor="org-region">Data region</Label>
            <Select defaultValue={organization?.region ?? "eu-west-1"}>
              <SelectTrigger id="org-region">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="eu-west-1">EU West · Ireland</SelectItem>
                <SelectItem value="eu-central-1">EU Central · Frankfurt</SelectItem>
                <SelectItem value="us-east-1">US East · Virginia</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-2xs text-faint-foreground">
              Region is fixed after the first event is ingested.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-plan">Plan</Label>
            <Input id="org-plan" defaultValue={organization?.plan ?? ""} disabled />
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

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-3.5 text-faint-foreground" />
            <CardTitle>Not yet available</CardTitle>
          </div>
          <span className="text-2xs text-faint-foreground">Shown for transparency</span>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          {/*
            Listed and visibly inert rather than omitted. An administrator
            evaluating InsideMap needs to know these controls do not exist yet;
            a screen that simply hid them would let somebody assume the platform
            enforces things it does not.
          */}
          <ToggleRow
            title="Enforce SSO"
            description="Would require every member to authenticate through a SAML provider. No SAML integration exists yet."
          />
          <ToggleRow
            title="Require multi-factor authentication"
            description="Would block members without a second factor. There is no enrolment flow yet, so switching this on would lock everybody out."
          />
          <ToggleRow
            title="Restrict access by IP range"
            description="Would refuse sessions from outside the configured ranges. Not implemented."
          />
        </CardContent>
      </Card>

      <ApiKeysCard />
      <WebhooksCard />
    </div>
  );
}

/**
 * The one security setting that currently does something.
 *
 * The API returns an `enforced` list with every settings response, and this
 * card renders only from that — so if the backend stops enforcing the timeout,
 * or starts enforcing something else, the console follows without a change
 * here.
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

          <Can permission="members.manage">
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

      {data && (
        <ul className="divide-y divide-border">
          {data.map((webhook) => (
            <li key={webhook.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium">
                  {webhook.name || hostOf(webhook.url)}
                  <span className="ml-2 font-normal capitalize text-faint-foreground">
                    {webhook.format}
                  </span>
                </p>
                {/* The path is elided: a Slack or Teams incoming-webhook URL is
                    itself the credential, so rendering it in full would put a
                    working secret on a settings screen. */}
                <p className="truncate font-mono text-2xs text-muted-foreground">
                  {hostOf(webhook.url)}/…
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
                  aria-label={`Remove ${webhook.name || hostOf(webhook.url)}`}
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

/** The host alone — the path of an incoming-webhook URL is the credential. */
function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return raw;
  }
}

/* --------------------------------------------------------------- billing -- */

export function BillingSettings() {
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Plan &amp; usage</CardTitle>
          <Badge variant="primary">Enterprise</Badge>
        </CardHeader>
        <CardContent className="p-4">
          <dl className="divide-y divide-border">
            <DefinitionRow label="Billing period">1 Aug 2026 – 31 Aug 2026</DefinitionRow>
            <DefinitionRow label="Events ingested">184.2M of 250M</DefinitionRow>
            <DefinitionRow label="Monitored processes">124 of unlimited</DefinitionRow>
            <DefinitionRow label="Seats">148 of 200</DefinitionRow>
            <DefinitionRow label="Next invoice">€18,400 on 1 Sep 2026</DefinitionRow>
          </dl>

          <div className="mt-4 space-y-1.5">
            <div className="flex items-baseline justify-between">
              <span className="eyebrow">Event quota</span>
              <span data-numeric className="text-2xs text-muted-foreground">
                73.7% used
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-chart-1" style={{ width: "73.7%" }} />
            </div>
          </div>
        </CardContent>
        <div className="flex items-center gap-2 border-t border-border px-4 py-2.5">
          <Button variant="outline" size="sm">
            View invoices
          </Button>
          <Button variant="ghost" size="sm" className="ml-auto" asChild>
            <Link href="/settings">
              Contact billing
              <ArrowUpRight />
            </Link>
          </Button>
        </div>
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
