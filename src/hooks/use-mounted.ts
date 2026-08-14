"use client";

import { useEffect, useState } from "react";

/**
 * True only after the first client render.
 *
 * Needed wherever the rendered output depends on something the server cannot
 * know — the resolved colour scheme being the obvious case. Branching on it
 * before mount produces a hydration mismatch.
 */
export function useMounted() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}
