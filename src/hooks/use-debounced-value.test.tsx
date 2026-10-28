import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDebouncedValue } from "./use-debounced-value";

describe("useDebouncedValue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not update until the value has been stable for the delay", () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useDebouncedValue(value, 280),
      { initialProps: { value: "p" } },
    );

    expect(result.current).toBe("p");

    rerender({ value: "pa" });
    rerender({ value: "pay" });
    expect(result.current).toBe("p");

    act(() => {
      vi.advanceTimersByTime(280);
    });

    expect(result.current).toBe("pay");
  });
});
