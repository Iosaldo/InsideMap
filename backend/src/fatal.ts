/**
 * Last-resort failure reporting for the entrypoints.
 *
 * Imported for its side effect, and imported before the application graph,
 * because a module that throws while it is being evaluated does so before any
 * statement in the entrypoint runs — there is no `try` to put around it and no
 * promise to attach a `.catch` to.
 *
 * Node's own default is to print an uncaught exception and exit non-zero, so in
 * a clean process this changes nothing. It is not redundant everywhere: a
 * `--require` hook or an instrumented dependency that registers its own
 * `uncaughtException` listener can absorb the error and let the process exit 0,
 * turning a startup failure into what looks like a clean shutdown to whatever
 * supervises it. Observed with a locally instrumented `@nestjs/core`: a missing
 * `DATABASE_URL` printed nothing and exited 0. Listeners all run, so registering
 * one that prints and exits 1 makes the outcome the same either way.
 */
process.on("uncaughtException", (error: unknown) => {
  console.error("InsideMap: uncaught exception", error);
  process.exit(1);
});

process.on("unhandledRejection", (reason: unknown) => {
  console.error("InsideMap: unhandled promise rejection", reason);
  process.exit(1);
});
