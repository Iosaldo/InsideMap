"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  Copy,
  KeyRound,
  ShieldCheck,
  Trash2,
  Webhook,
} from "lucide-react";
import { toast } from "sonner";

import { CopyableCode } from "@/components/common/json-viewer";
import { DefinitionRow, SectionHeader } from "@/components/common/page-header";
import { ErrorState, RowSkeleton } from "@/components/common/states";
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
import { useApiKeys, useOrganizations, useWebhooks } from "@/hooks/use-insight-queries";
import { formatDate, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

/* --------------------------------------------------------------- general -- */

export function GeneralSettings() {
  const { organizationId } = useAppState();
  const { data: organizations } = useOrganizations();
  const organization = organizations?.find((org) => org.id === organizationId);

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
          <Button variant="ghost" size="sm">
            Discard
          </Button>
          <Button size="sm" onClick={() => toast.success("Organization settings saved")}>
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
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-3.5 text-ok" />
            <CardTitle>Authentication</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          <ToggleRow
            title="Enforce SSO"
            description="Require every member to authenticate through the configured SAML provider. Password sign-in is disabled."
            defaultChecked
            meta="SAML · Okta"
          />
          <ToggleRow
            title="Require multi-factor authentication"
            description="Members without a second factor are blocked at sign-in until they enrol."
            defaultChecked
          />
          <ToggleRow
            title="Restrict access by IP range"
            description="Only allow sessions originating from the configured corporate ranges."
          />
          <ToggleRow
            title="Automatic session expiry"
            description="End inactive sessions after 8 hours."
            defaultChecked
          />
        </CardContent>
      </Card>

      <ApiKeysCard />
      <WebhooksCard />
    </div>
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
  const [checked, setChecked] = useState(Boolean(defaultChecked));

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
        onCheckedChange={(value) => {
          setChecked(value);
          toast.success(`${title} ${value ? "enabled" : "disabled"}`, {
            description: "This change is recorded in the audit log.",
          });
        }}
        aria-label={title}
        className="mt-0.5"
      />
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
          onClick={() =>
            toast.info("Create API key", {
              description: "The secret is shown once at creation and never again.",
            })
          }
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
                      created {formatDate(key.createdAt)} by {key.createdBy}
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
                  aria-label={`Revoke ${key.name}`}
                  className="text-muted-foreground hover:text-critical"
                  onClick={() =>
                    toast.warning(`${key.name} would be revoked`, {
                      description: "Any integration using this key stops working immediately.",
                    })
                  }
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

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Webhook className="size-3.5 text-muted-foreground" />
          <CardTitle>Webhooks</CardTitle>
        </div>
        <Button size="xs" variant="secondary" onClick={() => toast.info("Add webhook endpoint")}>
          Add endpoint
        </Button>
      </CardHeader>

      {isLoading && <RowSkeleton rows={3} />}

      {data && (
        <ul className="divide-y divide-border">
          {data.map((webhook) => (
            <li key={webhook.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-xs">{webhook.url}</p>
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
                <p
                  data-numeric
                  className={cn(
                    "text-xs font-medium",
                    webhook.successRatePct < 95 ? "text-critical" : "text-ok",
                  )}
                >
                  {webhook.successRatePct.toFixed(1)}%
                </p>
              </div>

              <div className="text-right">
                <p className="eyebrow">Last delivery</p>
                <p className="text-2xs text-muted-foreground">
                  {formatRelative(webhook.lastDeliveryAt, now)}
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
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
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
              onClick={() =>
                toast.error("Workspace deletion requires owner confirmation", {
                  description: "Only an owner can start this, and it requires typing the workspace name.",
                })
              }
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
            <Button variant="outline" size="sm" onClick={() => toast.success("Full export queued")}>
              <Copy />
              Request export
            </Button>
          }
        />
      </CardContent>
    </Card>
  );
}
