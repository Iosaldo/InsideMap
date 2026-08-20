"use client";

import { useEffect, useState } from "react";

/**
 * Drives the landing page's staged product animations.
 *
 * One timer, one integer, cumulative reveal: every visual that uses this shows
 * *more* of the intelligence chain as the phase advances rather than swapping
 * scenes, because the argument the page is making is that these steps are one
 * continuous system, not six screens.
 *
 * Two things it refuses to do:
 *   - run off-screen (an IntersectionObserver pauses it, so a visitor reading
 *     the footer is not paying for a hero animation they cannot see)
 *   - run at all under `prefers-reduced-motion`, where it jumps straight to the
 *     final phase so the reader gets the complete picture with no movement
 */
export function useFlowPhase(
  ref: React.RefObject<HTMLElement | null>,
  { steps, interval = 2000, holdAtEnd = 4200 }: { steps: number; interval?: number; holdAtEnd?: number },
) {
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduced) {
      setPhase(steps - 1);
      return;
    }

    const node = ref.current;
    if (!node) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    // The phase is tracked here rather than read back out of state, so that
    // scheduling the next tick stays outside the state updater. An updater that
    // starts a timer is impure, and React double-invokes updaters in
    // development — which would quietly leave a second, unreferenced timer
    // running and drive the animation at twice the intended speed.
    let current = 0;

    const tick = () => {
      current = (current + 1) % steps;
      setPhase(current);
      timer = setTimeout(tick, current === steps - 1 ? holdAtEnd : interval);
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          if (timer === undefined) timer = setTimeout(tick, interval);
        } else {
          clearTimeout(timer);
          timer = undefined;
        }
      },
      { threshold: 0.2 },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [ref, steps, interval, holdAtEnd]);

  return phase;
}
