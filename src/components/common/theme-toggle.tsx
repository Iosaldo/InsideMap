"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

import { Button } from "@/components/ui/button";
import { useMounted } from "@/hooks/use-mounted";

/**
 * The resolved theme is unknowable on the server, so the icon stays fixed until
 * after mount. Branching before then is a guaranteed hydration mismatch.
 */
export function ThemeToggle({ size = "icon-sm" }: { size?: "icon" | "icon-sm" | "icon-xs" }) {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useMounted();
  const isDark = mounted ? resolvedTheme === "dark" : true;

  return (
    <Button
      variant="ghost"
      size={size}
      aria-label={`Switch to ${isDark ? "light" : "dark"} appearance`}
      onClick={() => setTheme(isDark ? "light" : "dark")}
    >
      {isDark ? <Sun /> : <Moon />}
    </Button>
  );
}
