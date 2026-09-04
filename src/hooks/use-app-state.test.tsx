import { describe, expect, it } from "vitest";

import { AppStateProvider, useAppState } from "@/hooks/use-app-state";
import { REFERENCE_NOW, TIME_RANGES } from "@/lib/constants";
import { act, render, screen, waitFor } from "@/test/test-utils";

/**
 * Both values here were once pinned to `REFERENCE_NOW`, the constant the deleted
 * mock dataset was generated around. Every live surface then read a clock frozen
 * on the day that dataset was drawn: `/events` asked the API for a window that
 * had already closed, and every relative timestamp counted from it. Nothing
 * failed loudly — the screens just went empty — which is why the check is here.
 */

function Probe() {
  const { now, window: timeWindow, timeRange, setTimeRange } = useAppState();
  return (
    <div>
      <span data-testid="now">{now}</span>
      <span data-testid="from">{timeWindow.from}</span>
      <span data-testid="to">{timeWindow.to}</span>
      <button onClick={() => setTimeRange("1h")}>1h</button>
      <span data-testid="range">{timeRange}</span>
    </div>
  );
}

function read(id: string): number {
  return Number(screen.getByTestId(id).textContent);
}

/** Renders without `renderWithProviders`, which supplies its own AppStateProvider. */
function mount() {
  return render(
    <AppStateProvider>
      <Probe />
    </AppStateProvider>,
  );
}

describe("AppStateProvider", () => {
  it("puts the clock on real time once mounted", async () => {
    const before = Date.now();
    mount();

    await waitFor(() => expect(read("now")).not.toBe(REFERENCE_NOW));
    expect(read("now")).toBeGreaterThanOrEqual(before);
  });

  it("anchors the window to real time, not to the seed", async () => {
    mount();

    await waitFor(() => expect(read("to")).not.toBe(REFERENCE_NOW));

    // The window feeds the `from`/`to` the events list sends to the API. Anchored
    // in the past, it selects nothing that has been ingested since.
    const to = read("to");
    expect(Math.abs(to - Date.now())).toBeLessThan(5_000);
    expect(to - read("from")).toBe(TIME_RANGES["24h"].durationMs);
  });

  it("re-anchors when the range changes", async () => {
    mount();
    await waitFor(() => expect(read("to")).not.toBe(REFERENCE_NOW));

    await act(async () => {
      screen.getByRole("button", { name: "1h" }).click();
    });

    expect(screen.getByTestId("range").textContent).toBe("1h");
    expect(read("to") - read("from")).toBe(TIME_RANGES["1h"].durationMs);
  });
});
