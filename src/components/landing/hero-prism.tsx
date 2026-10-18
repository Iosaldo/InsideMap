"use client";

import { useEffect, useState } from "react";

import Prism from "@/components/landing/prism/Prism";

/**
 * Prism field behind the landing hero copy only — not the product mock, not
 * later sections. Frozen when the visitor asks for reduced motion.
 */
export function HeroPrism() {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  return (
    <Prism
      animationType="rotate"
      timeScale={reduced ? 0 : 0.1}
      height={8}
      baseWidth={4.4}
      scale={5}
      hueShift={-0.28}
      colorFrequency={2.6}
      glow={0.48}
      noise={0}
      transparent
      suspendWhenOffscreen
    />
  );
}
