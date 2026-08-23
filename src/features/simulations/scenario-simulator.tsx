"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { Loader2, Play, RotateCcw, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { ProcessGraphCanvas } from "@/features/processes/process-graph";
import { PredictedImpact } from "@/features/simulations/predicted-impact";
import { scenarioSchema, type ScenarioInput } from "@/features/simulations/scenario-schema";
import { ErrorState } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Label,
  Skeleton,
  Slider,
  Switch,
} from "@/components/ui/primitives";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/overlays";
import {
  useCurrentUser,
  useLeverLibrary,
  useProcess,
  useProcessGraph,
  useProcessOptions,
  useRunSimulation,
} from "@/hooks/use-insight-queries";
import { previewSimulation } from "@/lib/api/simulations.api";
import { formatDuration, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ScenarioLever, SimulationNodeOutcome } from "@/types/simulation";

/**
 * Three-pane simulator: configuration, topology, prediction.
 *
 * The prediction pane recomputes live as levers move — the point of the tool is
 * exploring the shape of the response, and making that a request/response cycle
 * would kill the exploration. The committed "Run" is a separate, recorded act.
 */
export function ScenarioSimulator() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialProcessId = searchParams.get("process") ?? undefined;

  const { data: processOptions } = useProcessOptions();
  const { data: leverLibrary } = useLeverLibrary();
  const { data: user } = useCurrentUser();
  const runSimulation = useRunSimulation();

  const [levers, setLevers] = useState<ScenarioLever[]>([]);

  const {
    control,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<ScenarioInput>({
    resolver: zodResolver(scenarioSchema),
    defaultValues: {
      name: "",
      processId: initialProcessId ?? "",
      levers: [],
    },
  });

  const processId = watch("processId");

  // Seed the lever set once the library loads, and default to the first process
  // if the URL did not name one.
  useEffect(() => {
    if (leverLibrary && levers.length === 0) setLevers(leverLibrary.map((lever) => ({ ...lever })));
  }, [leverLibrary, levers.length]);

  useEffect(() => {
    if (!processId && processOptions?.length) {
      setValue("processId", initialProcessId ?? processOptions[0].id);
    }
  }, [processOptions, processId, initialProcessId, setValue]);

  useEffect(() => {
    setValue("levers", levers.map((lever) => ({
      id: lever.id,
      kind: lever.kind,
      enabled: lever.enabled,
      // The API models an absent value as null; the form schema as undefined.
      value: lever.value ?? undefined,
      target: lever.target ?? undefined,
    })));
  }, [levers, setValue]);

  const { data: process } = useProcess(processId, Boolean(processId));
  const { data: graph, isLoading: graphLoading } = useProcessGraph(processId, Boolean(processId));

  const enabledCount = levers.filter((lever) => lever.enabled).length;

  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewSimulation>> | null>(null);

  useEffect(() => {
    if (!processId || enabledCount === 0) {
      setPreview(null);
      return;
    }

    let cancelled = false;
    void previewSimulation({
      name: "preview",
      processId,
      levers,
      createdBy: user?.email ?? "unknown",
    }).then((result) => {
      if (!cancelled) setPreview(result);
    }).catch(() => {
      if (!cancelled) setPreview(null);
    });

    return () => {
      cancelled = true;
    };
  }, [processId, levers, enabledCount, user?.email]);

  const updateLever = (id: string, patch: Partial<ScenarioLever>) =>
    setLevers((current) => current.map((lever) => (lever.id === id ? { ...lever, ...patch } : lever)));

  const onSubmit = handleSubmit((values) => {
    runSimulation.mutate(
      { name: values.name, processId: values.processId, levers, createdBy: user?.email ?? "unknown" },
      {
        onSuccess: (simulation) => {
          toast.success("Simulation complete", {
            description: `${simulation.name} finished in ${simulation.runtimeSeconds}s.`,
          });
          router.push(`/simulations/${simulation.id}`);
        },
        onError: () =>
          toast.error("Simulation failed", { description: "Nothing was changed. Try again." }),
      },
    );
  });

  return (
    <form onSubmit={onSubmit} className="grid gap-3 xl:grid-cols-[19rem_minmax(0,1fr)_21rem]">
      {/* ---------------------------------------------------- configuration -- */}
      <Card className="flex h-fit flex-col xl:sticky xl:top-4">
        <CardHeader>
          <CardTitle>Scenario</CardTitle>
          {enabledCount > 0 && (
            <Badge variant="primary">
              {enabledCount} lever{enabledCount === 1 ? "" : "s"}
            </Badge>
          )}
        </CardHeader>

        <CardContent className="space-y-4 p-4">
          <div className="space-y-1.5">
            <Label htmlFor="scenario-name">Scenario name</Label>
            <Controller
              name="name"
              control={control}
              render={({ field }) => (
                <Input
                  {...field}
                  id="scenario-name"
                  placeholder="Black Friday traffic profile"
                  aria-invalid={Boolean(errors.name)}
                />
              )}
            />
            {errors.name && <p className="text-2xs text-critical">{errors.name.message}</p>}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="scenario-process">Process</Label>
            <Controller
              name="processId"
              control={control}
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="scenario-process">
                    <SelectValue placeholder="Choose a process" />
                  </SelectTrigger>
                  <SelectContent>
                    {processOptions?.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
            {errors.processId && <p className="text-2xs text-critical">{errors.processId.message}</p>}
          </div>

          <div className="space-y-2.5 border-t border-border pt-3.5">
            <div className="flex items-center justify-between">
              <p className="eyebrow">Levers</p>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setLevers((current) =>
                    current.map((lever) => ({
                      ...lever,
                      enabled: false,
                      target: null,
                      // Back to the library's default, or null if the library
                      // has not loaded — never `undefined`, which would drop the
                      // key and leave the slider uncontrolled.
                      value: leverLibrary?.find((l) => l.id === lever.id)?.value ?? null,
                    })),
                  );
                  reset({ name: "", processId, levers: [] });
                }}
              >
                <RotateCcw />
                Reset
              </Button>
            </div>

            {levers.length === 0 && <Skeleton className="h-40 w-full" />}

            <ul className="space-y-2">
              {levers.map((lever) => (
                <li key={lever.id}>
                  <LeverControl
                    lever={lever}
                    process={process}
                    graph={graph}
                    onChange={(patch) => updateLever(lever.id, patch)}
                  />
                </li>
              ))}
            </ul>

            {errors.levers && (
              <p className="text-2xs text-critical">{errors.levers.message as string}</p>
            )}
          </div>
        </CardContent>

        <div className="border-t border-border p-4">
          <Button type="submit" className="w-full" disabled={runSimulation.isPending}>
            {runSimulation.isPending ? <Loader2 className="animate-spin" /> : <Play />}
            {runSimulation.isPending ? "Running simulation…" : "Run simulation"}
          </Button>
          <p className="mt-2 text-2xs leading-relaxed text-faint-foreground">
            Running records the scenario and its result. Nothing is applied to production.
          </p>
        </div>
      </Card>

      {/* -------------------------------------------------------- topology -- */}
      <Card className="min-h-[26rem] overflow-hidden bg-surface-sunken xl:h-[calc(100dvh-11rem)]">
        {graphLoading && <Skeleton className="size-full" />}
        {!graphLoading && graph && (
          <ProcessGraphCanvas
            graph={overlaySimulation(graph, preview?.nodeOutcomes)}
            showMiniMap={false}
          />
        )}
        {!graphLoading && !graph && (
          <ErrorState
            error={new Error("Choose a process to see its topology.")}
            className="m-6"
            compact
          />
        )}
      </Card>

      {/* ------------------------------------------------------ prediction -- */}
      <div className="xl:max-h-[calc(100dvh-11rem)] xl:overflow-y-auto">
        {preview ? (
          <PredictedImpact
            metrics={preview.metrics}
            nodeOutcomes={preview.nodeOutcomes}
            verdict={preview.verdict}
            verdictLevel={preview.verdictLevel}
            confidence={0.82}
            pending={runSimulation.isPending}
            assumptions={[
              "Arrival rate follows the distribution observed over the selected window.",
              "Dependency latency stays at its current level; third-party behaviour is not forecast.",
              "Capacity changes take effect immediately, with no warm-up period.",
            ]}
          />
        ) : (
          <Card>
            <CardContent className="flex flex-col items-center gap-3 px-5 py-14 text-center">
              <div className="flex size-9 items-center justify-center rounded-lg border border-forecast-border bg-forecast-bg text-forecast">
                <Sparkles className="size-4" />
              </div>
              <p className="text-[0.8125rem] font-medium">No scenario configured yet</p>
              <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                Enable a lever on the left. The prediction updates live as you adjust it, so you can find
                the point where something breaks before you commit to a run.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </form>
  );
}

/** Recolour graph nodes by simulated saturation so the topology carries the result. */
function overlaySimulation(
  graph: NonNullable<ReturnType<typeof useProcessGraph>["data"]>,
  outcomes: SimulationNodeOutcome[] | undefined,
) {
  if (!outcomes) return graph;
  const byId = new Map(outcomes.map((outcome) => [outcome.nodeKey, outcome]));

  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const outcome = byId.get(node.id);
      if (!outcome) return node;
      return {
        ...node,
        data: {
          ...node.data,
          status: outcome.becomesBottleneck
            ? ("critical" as const)
            : outcome.saturation > 0.7
              ? ("warning" as const)
              : node.data.status,
          latencyMs: outcome.simulatedLatencyMs,
        },
      };
    }),
  };
}

function LeverControl({
  lever,
  process,
  graph,
  onChange,
}: {
  lever: ScenarioLever;
  process: ReturnType<typeof useProcess>["data"];
  graph: ReturnType<typeof useProcessGraph>["data"];
  onChange: (patch: Partial<ScenarioLever>) => void;
}) {
  const needsTarget = lever.kind === "disable-dependency" || lever.kind === "remove-step";
  const targets =
    lever.kind === "disable-dependency"
      ? (process?.dependencies ?? []).map((dependency) => ({
          value: dependency.name,
          label: dependency.name,
        }))
      : (graph?.nodes ?? []).map((node) => ({ value: node.id, label: node.data.label }));

  return (
    <div
      className={cn(
        "rounded-md border px-2.5 py-2 transition-colors",
        lever.enabled ? "border-primary/40 bg-primary-muted/20" : "border-border",
      )}
    >
      <div className="flex items-start gap-2">
        <Switch
          id={lever.id}
          checked={lever.enabled}
          onCheckedChange={(checked) => onChange({ enabled: checked })}
          className="mt-0.5"
        />
        <label htmlFor={lever.id} className="min-w-0 flex-1 cursor-pointer">
          <span className="block text-xs font-medium">{lever.label}</span>
          <span className="mt-0.5 block text-2xs leading-relaxed text-faint-foreground">
            {lever.description}
          </span>
        </label>
      </div>

      {lever.enabled && (
        <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
          {needsTarget && (
            <Select value={lever.target ?? ""} onValueChange={(value) => onChange({ target: value })}>
              <SelectTrigger className="h-7 text-xs">
                <SelectValue placeholder="Choose a target" />
              </SelectTrigger>
              <SelectContent>
                {targets.map((target) => (
                  <SelectItem key={target.value} value={target.value}>
                    {target.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {lever.value != null && lever.minValue != null && lever.maxValue != null && (
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between">
                <span className="text-2xs text-faint-foreground">
                  {lever.minValue}
                  {lever.unit === "ratio" ? "×" : ""}
                </span>
                <span data-numeric className="text-xs font-semibold text-primary">
                  {formatLeverValue(lever)}
                </span>
                <span className="text-2xs text-faint-foreground">
                  {lever.maxValue}
                  {lever.unit === "ratio" ? "×" : ""}
                </span>
              </div>
              <Slider
                value={[lever.value]}
                min={lever.minValue}
                max={lever.maxValue}
                step={lever.step ?? 0.1}
                onValueChange={([value]) => onChange({ value })}
                aria-label={lever.label}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatLeverValue(lever: ScenarioLever) {
  if (lever.value == null) return "—";
  if (lever.unit === "ms") return formatDuration(lever.value);
  if (lever.unit === "ratio") return `${lever.value.toFixed(1)}×`;
  return formatNumber(lever.value, { decimals: 0 });
}
