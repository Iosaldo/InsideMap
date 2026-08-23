import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * Component/hook/unit tests for the Next.js console. Kept separate from the
 * backend's vitest config (backend/vitest.config.ts), which runs under Node
 * with NestJS's decorator metadata; this one runs under jsdom so React
 * components can mount and Testing Library can query the DOM.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["backend/**", "node_modules/**", ".next/**"],
    css: false,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/app/**",
        "src/components/ui/**",
        "src/mocks/**",
      ],
    },
  },
});
