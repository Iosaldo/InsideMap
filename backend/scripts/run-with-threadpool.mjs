/**
 * Starts Node with an optional larger libuv thread pool.
 *
 * scrypt (password verify) runs on that pool. Raising UV_THREADPOOL_SIZE helps
 * concurrent logins only when the machine has spare cores; forcing 16 on a
 * small box made each hash slower. Leave unset for Node's default of 4, or set
 * UV_THREADPOOL_SIZE in the environment before start.
 *
 * Usage: node scripts/run-with-threadpool.mjs dist/main.js
 */
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("usage: node scripts/run-with-threadpool.mjs <entry> [...args]");
  process.exit(1);
}

const env = { ...process.env };
if (!env.UV_THREADPOOL_SIZE) {
  env.UV_THREADPOOL_SIZE = "4";
}

const child = spawn(process.execPath, args, {
  stdio: "inherit",
  env,
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
