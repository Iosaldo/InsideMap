/**
 * Deterministic pseudo-random source (mulberry32).
 *
 * Every mock value in the product is derived from a seeded generator rather than
 * `Math.random()`. Server-rendered and client-rendered output must be byte
 * identical, and a dataset that reshuffles on each render makes the UI
 * impossible to review.
 */
export function createRandom(seed: number) {
  let state = seed >>> 0;

  const next = () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    /** Uniform float in [min, max). */
    float(min: number, max: number) {
      return min + next() * (max - min);
    },
    /** Uniform integer in [min, max] inclusive. */
    int(min: number, max: number) {
      return Math.floor(min + next() * (max - min + 1));
    },
    bool(probability = 0.5) {
      return next() < probability;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
    /** Weighted pick; weights need not sum to 1. */
    weighted<T>(entries: ReadonlyArray<readonly [T, number]>): T {
      const total = entries.reduce((acc, [, w]) => acc + w, 0);
      let roll = next() * total;
      for (const [value, weight] of entries) {
        roll -= weight;
        if (roll <= 0) return value;
      }
      return entries[entries.length - 1][0];
    },
    sample<T>(items: readonly T[], count: number): T[] {
      const pool = [...items];
      const out: T[] = [];
      for (let i = 0; i < count && pool.length > 0; i += 1) {
        out.push(pool.splice(Math.floor(next() * pool.length), 1)[0]);
      }
      return out;
    },
    /** Approximately normal via central limit; used for latency jitter. */
    gaussian(mean: number, stdDev: number) {
      const u = (next() + next() + next() + next() + next() + next() - 3) / 3;
      return mean + u * stdDev;
    },
    hex(length: number) {
      let out = "";
      const chars = "0123456789abcdef";
      for (let i = 0; i < length; i += 1) out += chars[Math.floor(next() * 16)];
      return out;
    },
  };
}

export type Random = ReturnType<typeof createRandom>;

/**
 * Builds a time series that drifts, wobbles daily and optionally degrades toward
 * the present — the shape real operational metrics actually have.
 */
export function buildSeries(options: {
  rng: Random;
  points: number;
  endsAt: number;
  intervalMs: number;
  base: number;
  volatility: number;
  /** Fractional change applied linearly across the window. */
  drift?: number;
  /** Extra degradation concentrated in the final `spikeShare` of the window. */
  spike?: number;
  spikeShare?: number;
  min?: number;
  max?: number;
  seasonalAmplitude?: number;
}) {
  const {
    rng,
    points,
    endsAt,
    intervalMs,
    base,
    volatility,
    drift = 0,
    spike = 0,
    spikeShare = 0.25,
    min = 0,
    max = Number.POSITIVE_INFINITY,
    seasonalAmplitude = 0.06,
  } = options;

  const series: Array<{ t: number; value: number }> = [];
  const spikeStart = Math.floor(points * (1 - spikeShare));

  for (let i = 0; i < points; i += 1) {
    const progress = i / Math.max(1, points - 1);
    const t = endsAt - (points - 1 - i) * intervalMs;

    const daily = Math.sin((t / 86_400_000) * Math.PI * 2) * seasonalAmplitude;
    const driftFactor = 1 + drift * progress;
    const noise = rng.gaussian(0, volatility);

    let value = base * driftFactor * (1 + daily) * (1 + noise);

    if (spike > 0 && i >= spikeStart) {
      const spikeProgress = (i - spikeStart) / Math.max(1, points - spikeStart);
      value *= 1 + spike * Math.pow(spikeProgress, 1.6);
    }

    series.push({ t, value: Math.min(max, Math.max(min, value)) });
  }

  return series;
}

export function roundSeries(
  series: Array<{ t: number; value: number }>,
  decimals = 2,
) {
  const factor = 10 ** decimals;
  return series.map(({ t, value }) => ({ t, value: Math.round(value * factor) / factor }));
}
