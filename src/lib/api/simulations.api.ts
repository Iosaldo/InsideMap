import { http } from "./client";
import type {
  ScenarioLever,
  SimulatedMetric,
  Simulation,
  SimulationNodeOutcome,
} from "@/types/simulation";

export function listSimulations(): Promise<Simulation[]> {
  return http<Simulation[]>("/simulations");
}

export function getSimulation(id: string): Promise<Simulation> {
  return http<Simulation>(`/simulations/${encodeURIComponent(id)}`);
}

export function getLeverLibrary(): Promise<ScenarioLever[]> {
  return http<ScenarioLever[]>("/simulations/levers");
}

export interface RunSimulationInput {
  name: string;
  processId: string;
  levers: ScenarioLever[];
  createdBy: string;
}

export interface SimulationPreview {
  metrics: SimulatedMetric[];
  nodeOutcomes: SimulationNodeOutcome[];
  verdict: string;
  verdictLevel: Simulation["verdictLevel"];
}

export function runSimulation(input: RunSimulationInput): Promise<Simulation> {
  return http<Simulation>("/simulations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function previewSimulation(input: RunSimulationInput): Promise<SimulationPreview> {
  return http<SimulationPreview>("/simulations/preview", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
