"use client";

import { useEffect, useRef } from "react";

interface HotkeyOptions {
  /** Fire even when focus is inside an input or textarea. */
  allowInInputs?: boolean;
  enabled?: boolean;
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * Keyboard shortcut binding. `key` uses the form `mod+k`, `shift+/`, `escape`.
 * `mod` maps to Cmd on Apple platforms and Ctrl everywhere else.
 */
export function useHotkey(
  key: string,
  handler: (event: KeyboardEvent) => void,
  { allowInInputs = false, enabled = true }: HotkeyOptions = {},
) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;

    const parts = key.toLowerCase().split("+");
    const needsMod = parts.includes("mod");
    const needsShift = parts.includes("shift");
    const needsAlt = parts.includes("alt");
    const mainKey = parts.filter((part) => !["mod", "shift", "alt"].includes(part))[0];

    const onKeyDown = (event: KeyboardEvent) => {
      if (!allowInInputs && isEditableTarget(event.target)) return;

      const mod = event.metaKey || event.ctrlKey;
      if (needsMod !== mod) return;
      if (needsShift !== event.shiftKey) return;
      if (needsAlt !== event.altKey) return;
      if (event.key.toLowerCase() !== mainKey) return;

      event.preventDefault();
      handlerRef.current(event);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [key, allowInInputs, enabled]);
}
