/**
 * Runs the TypeScript watcher and the compiled entry point side by side.
 *
 * The obvious form — `tsc --watch & node --watch dist/main.js` — is a POSIX
 * shell idiom, and npm runs scripts through cmd.exe on Windows, where `&` is a
 * sequential separator rather than backgrounding. `tsc --watch` never exits, so
 * the second half never ran: the build succeeded, the log stopped at "Watching
 * for file changes.", and :4000 was never bound. That reads as a crash from the
 * console, which reports it as "The InsideMap API is not reachable."
 *
 * Both halves are spawned from Node rather than from a shell, so the behaviour
 * is the same on every platform. TypeScript is invoked through its own JS entry
 * point instead of `node_modules/.bin/tsc`, which needs a shell on Windows to
 * resolve the `.cmd` shim.
 */
import { spawn } from "node:child_process";

const entry = process.argv[2];
if (!entry) {
  console.error("usage: node scripts/dev.mjs <dist/entry.js>");
  process.exit(1);
}

const children = [
  spawn(
    process.execPath,
    ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"],
    { stdio: "inherit" },
  ),
  spawn(process.execPath, ["--watch", entry], {
    stdio: "inherit",
    env: {
      ...process.env,
      ...(process.env.UV_THREADPOOL_SIZE ? {} : { UV_THREADPOOL_SIZE: "4" }),
    },
  }),
];

// Either half exiting takes the other with it. A watcher left running against a
// dead server — or a server left holding :4000 after its watcher died — is the
// state that makes the next `npm run dev` fail with EADDRINUSE.
let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill();
  process.exit(code ?? 0);
}

for (const child of children) child.on("exit", shutdown);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => shutdown(0));
