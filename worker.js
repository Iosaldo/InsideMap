// Cloudflare entry point: the OpenNext worker behind a sign-in rate limit.
import app from "./.open-next/worker.js";
import { limitAuthAttempt } from "./src/lib/cloudflare/auth-rate-limit";

const worker = {
  async fetch(request, env, ctx) {
    return (await limitAuthAttempt(request, env.AUTH_RATE_LIMITER)) ?? app.fetch(request, env, ctx);
  },
};

export default worker;
