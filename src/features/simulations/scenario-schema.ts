import { z } from "zod";

/**
 * Scenario validation.
 *
 * The simulator will happily model an absurd configuration, and the results
 * would look just as authoritative as a sensible one — so the boundaries are
 * enforced here rather than left to the model to shrug off.
 */
export const leverSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "traffic-multiplier",
    "disable-dependency",
    "capacity-change",
    "sla-target",
    "remove-step",
    "async-queue",
    "retry-policy",
  ]),
  enabled: z.boolean(),
  value: z.number().optional(),
  target: z.string().optional(),
});

export const scenarioSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, { error: "Give the scenario a name you will recognise in the results list." })
      .max(80, { error: "Keep the name under 80 characters." }),
    processId: z.string().min(1, { error: "Choose the process to model." }),
    levers: z.array(leverSchema),
  })
  .refine((scenario) => scenario.levers.some((lever) => lever.enabled), {
    error: "Enable at least one lever — an unchanged scenario has nothing to predict.",
    path: ["levers"],
  })
  .refine(
    (scenario) =>
      scenario.levers
        .filter((lever) => lever.enabled)
        .every((lever) =>
          lever.kind === "disable-dependency" || lever.kind === "remove-step"
            ? Boolean(lever.target)
            : true,
        ),
    {
      error: "Structural levers need a target — pick the dependency or step to model without.",
      path: ["levers"],
    },
  );

export type ScenarioInput = z.infer<typeof scenarioSchema>;
