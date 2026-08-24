import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where configuration is validated, rather than whether it is.
 *
 * The schema has its own coverage; what this pins down is the timing. When the
 * graph was assembled in the `@Module({...})` decorator, a rejected environment
 * threw while `app.module.ts` was being imported — before `bootstrap()` was
 * called, so the entrypoint's `.catch` never saw it and the process died
 * without printing the reason. Both halves matter: importing the module must be
 * inert, and `forRoot()` must be the thing that throws.
 */
describe("AppModule", () => {
  const environment = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    process.env.PERSISTENCE_DRIVER = "postgres";
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    process.env = { ...environment };
  });

  // Generous, because this import transforms and evaluates the whole graph —
  // every controller, service and adapter — and the default 5s is not enough
  // for it when the rest of the suite is running alongside.
  it(
    "does not read the environment while being imported",
    async () => {
      await expect(import("./app.module")).resolves.toHaveProperty("AppModule");
    },
    30_000,
  );

  it("reports an invalid environment when the entrypoint assembles the graph", async () => {
    const { AppModule } = await import("./app.module");

    expect(() => AppModule.forRoot()).toThrow(/DATABASE_URL is required/);
  });
});
