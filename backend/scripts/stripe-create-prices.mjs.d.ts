export const STRIPE_API: string;
export const STRIPE_VERSION: string;
export const TAX_CODE: string;
export const TAX_BEHAVIOR: string;

export const SKUS: Array<{
  id: string;
  name: string;
  description: string;
  monthlyCents: number;
  lookupKey: string;
}>;

export const LIVE_MONTHLY_PRICE_IDS: Record<string, string>;

type TestFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export function parseArgs(argv: string[]): { dryRun: boolean };

export function syncPrices(options: {
  secret?: string;
  dryRun?: boolean;
  fetchImpl?: TestFetch;
  log?: { error?: (...args: unknown[]) => void; log?: (...args: unknown[]) => void };
}): Promise<{
  env: Record<string, string>;
  actions: Array<Record<string, unknown>>;
  dryRun: boolean;
}>;

export function main(
  argv?: string[],
  env?: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
): Promise<void>;
