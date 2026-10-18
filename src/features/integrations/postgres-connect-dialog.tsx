"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { IntegrationVendorIcon } from "./integration-icon";
import { ErrorState } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import {
  useCreateIntegration,
  useIntegrationResources,
  useMapIntegrationResources,
  useProbeIntegrationConnection,
  useSyncIntegration,
  useUpdateIntegrationConnection,
} from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import type {
  CatalogueEntry,
  ConnectorResource,
  PostgresConnectionInput,
  PostgresTableMapping,
} from "@/lib/api/integrations.api";
import type { Integration } from "@/types/organization";

type Step = "connection" | "tables" | "mapping";

export function PostgresConnectDialog({
  entry,
  integration,
  open,
  onOpenChange,
  startAt = "connection",
}: {
  entry: CatalogueEntry;
  integration?: Integration | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  startAt?: Step;
}) {
  const [step, setStep] = useState<Step>(startAt);
  const [form, setForm] = useState<PostgresConnectionInput>({
    host: "",
    port: 5432,
    database: "",
    user: "",
    password: "",
    ssl: "require",
  });
  const [account, setAccount] = useState<string | null>(null);
  const [integrationId, setIntegrationId] = useState<string | null>(integration?.id ?? null);
  const [selected, setSelected] = useState<string[]>([]);
  const [mappings, setMappings] = useState<Record<string, PostgresTableMapping>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const probe = useProbeIntegrationConnection();
  const create = useCreateIntegration();
  const rotate = useUpdateIntegrationConnection();
  const map = useMapIntegrationResources();
  const pull = useSyncIntegration();
  const resourcesQuery = useIntegrationResources(open && step !== "connection" ? integrationId : null);

  const existing = Boolean(integration?.id);

  useEffect(() => {
    if (!open) return;
    setStep(startAt);
    setIntegrationId(integration?.id ?? null);
  }, [open, startAt, integration?.id]);

  useEffect(() => {
    const listed = resourcesQuery.data;
    if (!listed?.length) return;
    const preset = listed.filter((table) => table.selected);
    if (preset.length === 0) return;
    setSelected((current) => (current.length > 0 ? current : preset.map((table) => table.id)));
    setMappings((current) => {
      if (Object.keys(current).length > 0) return current;
      return Object.fromEntries(
        preset.map((table) => [table.id, table.mapping ?? defaultMapping(table)]),
      );
    });
  }, [resourcesQuery.data]);

  function reset() {
    setStep(startAt);
    setAccount(null);
    setIntegrationId(integration?.id ?? null);
    setSelected([]);
    setMappings({});
    setFailure(null);
    setForm({
      host: "",
      port: 5432,
      database: "",
      user: "",
      password: "",
      ssl: "require",
    });
    probe.reset();
    create.reset();
    rotate.reset();
    map.reset();
  }

  function close() {
    onOpenChange(false);
    reset();
  }

  async function testAndSave() {
    setFailure(null);
    try {
      const report = await probe.mutateAsync({ vendor: "postgres", connection: form });
      setAccount(report.accountLabel);
      if (existing && integration) {
        await rotate.mutateAsync({ id: integration.id, connection: form });
        setIntegrationId(integration.id);
        toast.success("Connection updated", { description: report.detail });
      } else {
        const created = await create.mutateAsync({ vendor: "postgres", connection: form });
        setIntegrationId(created.integration.id);
        toast.success("Connected to PostgreSQL", { description: report.detail });
      }
      setStep("tables");
    } catch (caught) {
      setFailure(
        caught instanceof ApiError
          ? (caught.detail ?? caught.message)
          : "The database refused the connection.",
      );
    }
  }

  function toggleTable(id: string, resource: ConnectorResource) {
    setSelected((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      setMappings((maps) => ({
        ...maps,
        [id]: maps[id] ?? defaultMapping(resource),
      }));
      return [...current, id];
    });
  }

  async function saveMappings() {
    if (!integrationId || selected.length === 0) return;
    setFailure(null);
    try {
      await map.mutateAsync({
        id: integrationId,
        resources: selected.map((resource) => ({
          resource,
          mapping: mappings[resource] ?? defaultMappingFromId(resource),
        })),
      });
      await pull.mutateAsync(integrationId).catch(() => undefined);
      toast.success("Tables mapped", {
        description: "InsideMap will poll these tables for new rows.",
      });
      close();
    } catch (caught) {
      setFailure(
        caught instanceof ApiError
          ? (caught.detail ?? caught.message)
          : "Those tables could not be mapped.",
      );
    }
  }

  const tables = resourcesQuery.data ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else onOpenChange(true);
      }}
    >
      <DialogContent className="max-w-2xl">
        <div className="border-b border-border p-4">
          <DialogTitle className="flex items-center gap-2">
            <IntegrationVendorIcon vendor="postgres" className="size-7" />
            {step === "connection"
              ? existing
                ? "Update PostgreSQL connection"
                : "Connect PostgreSQL"
              : step === "tables"
                ? "Choose tables"
                : "Map columns to events"}
          </DialogTitle>
          <DialogDescription className="mt-1">
            {step === "connection"
              ? "Use a read-only user. The host must be reachable from the InsideMap worker — a public hostname with an IP allowlist, or a private address on a self-hosted deployment."
              : step === "tables"
                ? "Each selected table becomes a stream of events. System catalogs are hidden."
                : "Pick which columns become the event time, entity, and type. Extra columns are stored as payload."}
          </DialogDescription>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-4">
          {step === "connection" && (
            <ConnectionForm
              form={form}
              onChange={setForm}
              failure={failure}
              pending={probe.isPending || create.isPending || rotate.isPending}
              account={account}
              onTest={testAndSave}
              onCancel={close}
            />
          )}

          {step === "tables" && (
            <TableStep
              tables={tables}
              selected={selected}
              loading={resourcesQuery.isLoading}
              error={resourcesQuery.error}
              onRetry={() => void resourcesQuery.refetch()}
              onToggle={toggleTable}
              onBack={() => setStep("connection")}
              onNext={() => {
                if (selected.length === 0) {
                  setFailure("Choose at least one table.");
                  return;
                }
                setFailure(null);
                setStep("mapping");
              }}
              failure={failure}
            />
          )}

          {step === "mapping" && (
            <MappingStep
              tables={tables.filter((table) => selected.includes(table.id))}
              mappings={mappings}
              onChange={(id, mapping) =>
                setMappings((current) => ({ ...current, [id]: mapping }))
              }
              failure={failure}
              pending={map.isPending}
              onBack={() => setStep("tables")}
              onSave={saveMappings}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ConnectionForm({
  form,
  onChange,
  failure,
  pending,
  account,
  onTest,
  onCancel,
}: {
  form: PostgresConnectionInput;
  onChange: (form: PostgresConnectionInput) => void;
  failure: string | null;
  pending: boolean;
  account: string | null;
  onTest: () => void;
  onCancel: () => void;
}) {
  function patch<K extends keyof PostgresConnectionInput>(key: K, value: PostgresConnectionInput[K]) {
    onChange({ ...form, [key]: value });
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Host" className="sm:col-span-2">
          <Input
            value={form.host}
            autoComplete="off"
            placeholder="db.internal.example"
            onChange={(event) => patch("host", event.target.value)}
          />
        </Field>
        <Field label="Port">
          <Input
            type="number"
            value={form.port}
            onChange={(event) => patch("port", Number(event.target.value) || 5432)}
          />
        </Field>
        <Field label="Database">
          <Input
            value={form.database}
            autoComplete="off"
            onChange={(event) => patch("database", event.target.value)}
          />
        </Field>
        <Field label="User">
          <Input
            value={form.user}
            autoComplete="off"
            onChange={(event) => patch("user", event.target.value)}
          />
        </Field>
        <Field label="Password">
          <Input
            type="password"
            value={form.password}
            autoComplete="new-password"
            onChange={(event) => patch("password", event.target.value)}
          />
        </Field>
      </div>
      <Field label="SSL">
        <select
          className="flex h-8 w-full rounded-md border border-input bg-surface-inset px-2.5 text-[0.8125rem]"
          value={form.ssl}
          onChange={(event) => patch("ssl", event.target.value as PostgresConnectionInput["ssl"])}
        >
          <option value="require">Require</option>
          <option value="disable">Disable (development only)</option>
        </select>
      </Field>
      <p className="text-2xs text-muted-foreground">
        Prefer a user that can only SELECT. InsideMap sets the session to read-only and does not
        install triggers or open a replication slot.
      </p>
      {account && (
        <p className="text-2xs text-muted-foreground">Last successful probe: {account}</p>
      )}
      {failure && (
        <p role="alert" className="flex items-start gap-2 text-[0.8125rem] text-critical">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {failure}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button size="sm" onClick={onTest} disabled={pending || !form.host || !form.database || !form.user}>
          {pending && <Loader2 className="animate-spin" />}
          Test connection
        </Button>
      </div>
    </div>
  );
}

function TableStep({
  tables,
  selected,
  loading,
  error,
  onRetry,
  onToggle,
  onBack,
  onNext,
  failure,
}: {
  tables: ConnectorResource[];
  selected: string[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onToggle: (id: string, resource: ConnectorResource) => void;
  onBack: () => void;
  onNext: () => void;
  failure: string | null;
}) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return tables;
    return tables.filter((table) => table.id.toLowerCase().includes(needle));
  }, [tables, query]);

  return (
    <div className="space-y-3">
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter tables…" />
      {loading && <p className="text-xs text-muted-foreground">Listing tables…</p>}
      {error != null && <ErrorState error={error} onRetry={onRetry} />}
      <ul className="max-h-72 space-y-1 overflow-y-auto">
        {filtered.map((table) => {
          const checked = selected.includes(table.id);
          return (
            <li key={table.id}>
              <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2 text-[0.8125rem]">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={checked}
                  onChange={() => onToggle(table.id, table)}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{table.label}</span>
                  <span className="mt-0.5 block text-2xs text-muted-foreground">
                    {table.description}
                  </span>
                </span>
                {table.private && (
                  <Badge variant="outline" className="shrink-0">
                    Internal
                  </Badge>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      {failure && <p role="alert" className="text-[0.8125rem] text-critical">{failure}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          Back
        </Button>
        <Button size="sm" onClick={onNext} disabled={selected.length === 0}>
          Map columns
        </Button>
      </div>
    </div>
  );
}

function MappingStep({
  tables,
  mappings,
  onChange,
  failure,
  pending,
  onBack,
  onSave,
}: {
  tables: ConnectorResource[];
  mappings: Record<string, PostgresTableMapping>;
  onChange: (id: string, mapping: PostgresTableMapping) => void;
  failure: string | null;
  pending: boolean;
  onBack: () => void;
  onSave: () => void;
}) {
  return (
    <div className="space-y-4">
      {tables.map((table) => {
        const mapping = mappings[table.id] ?? defaultMapping(table);
        const columns = table.columns ?? [];
        return (
          <section key={table.id} className="space-y-2 rounded-md border border-border p-3">
            <p className="text-xs font-semibold">{table.label}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <ColumnSelect
                label="Occurred at"
                columns={columns}
                value={mapping.occurredAtColumn}
                onChange={(occurredAtColumn) =>
                  onChange(table.id, {
                    ...mapping,
                    occurredAtColumn,
                    watermarkColumn: mapping.watermarkColumn || occurredAtColumn,
                  })
                }
              />
              <ColumnSelect
                label="Entity id"
                columns={columns}
                value={mapping.entityIdColumn}
                onChange={(entityIdColumn) => onChange(table.id, { ...mapping, entityIdColumn })}
              />
              <ColumnSelect
                label="Watermark"
                columns={columns}
                value={mapping.watermarkColumn}
                onChange={(watermarkColumn) =>
                  onChange(table.id, {
                    ...mapping,
                    watermarkColumn,
                    watermarkType: inferWatermarkType(
                      columns.find((column) => column.name === watermarkColumn)?.dataType,
                    ),
                  })
                }
              />
              <Field label="Event type">
                <div className="space-y-1.5">
                  <select
                    className="flex h-8 w-full rounded-md border border-input bg-surface-inset px-2.5 text-[0.8125rem]"
                    value={mapping.eventTypeMode}
                    onChange={(event) =>
                      onChange(table.id, {
                        ...mapping,
                        eventTypeMode: event.target.value as PostgresTableMapping["eventTypeMode"],
                      })
                    }
                  >
                    <option value="static">Static value</option>
                    <option value="column">From a column</option>
                  </select>
                  {mapping.eventTypeMode === "static" ? (
                    <Input
                      value={mapping.eventTypeValue}
                      onChange={(event) =>
                        onChange(table.id, { ...mapping, eventTypeValue: event.target.value })
                      }
                    />
                  ) : (
                    <select
                      className="flex h-8 w-full rounded-md border border-input bg-surface-inset px-2.5 text-[0.8125rem]"
                      value={mapping.eventTypeValue}
                      onChange={(event) =>
                        onChange(table.id, { ...mapping, eventTypeValue: event.target.value })
                      }
                    >
                      {columns.map((column) => (
                        <option key={column.name} value={column.name}>
                          {column.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </Field>
            </div>
            <p className="text-2xs text-muted-foreground">Payload columns</p>
            <div className="flex flex-wrap gap-2">
              {columns.map((column) => {
                const checked = mapping.payloadColumns.includes(column.name);
                return (
                  <label key={column.name} className="flex items-center gap-1.5 text-2xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const payloadColumns = checked
                          ? mapping.payloadColumns.filter((name) => name !== column.name)
                          : [...mapping.payloadColumns, column.name];
                        onChange(table.id, { ...mapping, payloadColumns });
                      }}
                    />
                    {column.name}
                  </label>
                );
              })}
            </div>
          </section>
        );
      })}
      {failure && <p role="alert" className="text-[0.8125rem] text-critical">{failure}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onBack} disabled={pending}>
          Back
        </Button>
        <Button size="sm" onClick={onSave} disabled={pending}>
          {pending && <Loader2 className="animate-spin" />}
          Save and sync
        </Button>
      </div>
    </div>
  );
}

function ColumnSelect({
  label,
  columns,
  value,
  onChange,
}: {
  label: string;
  columns: Array<{ name: string; dataType: string }>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label}>
      <select
        className="flex h-8 w-full rounded-md border border-input bg-surface-inset px-2.5 text-[0.8125rem]"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {columns.map((column) => (
          <option key={column.name} value={column.name}>
            {column.name} · {column.dataType}
          </option>
        ))}
      </select>
    </Field>
  );
}

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={className}>
      <span className="eyebrow">{label}</span>
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function defaultMapping(resource: ConnectorResource): PostgresTableMapping {
  const columns = resource.columns ?? [];
  const names = columns.map((column) => column.name);
  const occurred =
    columns.find((column) => /timestamp|timestamptz|datetime/i.test(column.dataType))?.name ??
    names.find((name) => /(_at|time|date)$/i.test(name)) ??
    names[0] ??
    "id";
  const entity =
    names.find((name) => name === "id" || name.endsWith("_id")) ?? names[0] ?? "id";
  const table = resource.id.split(".").at(-1) ?? "row";
  return {
    occurredAtColumn: occurred,
    entityIdColumn: entity,
    eventTypeMode: "static",
    eventTypeValue: `${table}.changed`,
    watermarkColumn: occurred,
    watermarkType: inferWatermarkType(
      columns.find((column) => column.name === occurred)?.dataType,
    ),
    payloadColumns: names.filter((name) => name !== occurred && name !== entity).slice(0, 12),
    outcomeColumn: names.find((name) => /status|outcome|state/i.test(name)) ?? null,
  };
}

function defaultMappingFromId(id: string): PostgresTableMapping {
  const table = id.split(".").at(-1) ?? "row";
  return {
    occurredAtColumn: "updated_at",
    entityIdColumn: "id",
    eventTypeMode: "static",
    eventTypeValue: `${table}.changed`,
    watermarkColumn: "updated_at",
    watermarkType: "timestamp",
    payloadColumns: [],
    outcomeColumn: null,
  };
}

function inferWatermarkType(dataType: string | undefined): PostgresTableMapping["watermarkType"] {
  if (!dataType) return "timestamp";
  if (/int|numeric|decimal|double|real/i.test(dataType)) return "number";
  if (/timestamp|date|time/i.test(dataType)) return "timestamp";
  return "text";
}
