import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { config } from "dotenv";

/**
 * Reads `backend/.env` into `process.env`, for its side effect only.
 *
 * `.env.example` tells the reader to copy it to `.env` and says the application
 * validates that file at startup — but nothing was loading it, so every local
 * run outside Docker booted on bare `process.env`, fell back to the schema's
 * `postgres`/`redis` defaults, and died on "DATABASE_URL is required". Compose
 * and the production deployment inject their variables directly and never
 * noticed; only `npm run dev` did.
 *
 * Two properties matter here:
 *
 *   - **The real environment always wins.** `override: false` means a variable
 *     already set by Docker, CI or the shell is never replaced by a stale file
 *     left in a working copy. A `.env` can only fill gaps.
 *   - **The path is resolved from this file, not from the working directory.**
 *     `npm run dev`, `node dist/main.js` and `tsx prisma/seed.ts` are launched
 *     from different places; anchoring on `__dirname` gives all of them the
 *     same answer.
 *
 * Import it for its side effect, first, before anything that reads config:
 *
 * ```ts
 * import "./config/load-env";
 * ```
 *
 * A missing file is not an error. That is the Docker case, and the deployment
 * case, and both are correct.
 */

// dist/config/load-env.js and src/config/load-env.ts are both two levels below
// the package root, so one expression covers the compiled and the source path.
const packageRoot = resolve(dirname(__filename), "..", "..");
const envFile = resolve(packageRoot, ".env");

if (existsSync(envFile)) {
  config({ path: envFile, override: false, quiet: true });
}
