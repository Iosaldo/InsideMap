import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

/**
 * scrypt runs here, not on the process libuv pool.
 *
 * `crypto.scrypt` is a libuv job. Node has four of those by default, shared
 * with `fs` and `dns.lookup`. Twenty logins fill that queue and stall unrelated
 * I/O. Each of these workers calls `scryptSync` on its own thread, so the size
 * of this pool is the number of hashes in flight — and the RAM they reserve —
 * without touching UV_THREADPOOL_SIZE.
 *
 * The source is `eval`'d so the same file works from `src/` (Vitest) and from
 * `dist/` (the runtime image copies only `dist/`).
 */
const WORKER_SOURCE = `
"use strict";
const { parentPort } = require("node:worker_threads");
const { scryptSync } = require("node:crypto");
if (!parentPort) {
  throw new Error("scrypt worker started without a parent port");
}
parentPort.on("message", (job) => {
  try {
    const digest = scryptSync(job.password, Buffer.from(job.saltB64, "base64"), job.keylen, {
      N: job.N,
      r: job.r,
      p: job.p,
      maxmem: job.maxmem,
    });
    parentPort.postMessage({ id: job.id, ok: true, digestB64: Buffer.from(digest).toString("base64") });
  } catch (error) {
    parentPort.postMessage({
      id: job.id,
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});
`;

type DeriveInput = {
  password: string;
  salt: Buffer;
  keylen: number;
  N: number;
  r: number;
  p: number;
  maxmem: number;
};

type Pending = {
  resolve: (digest: Buffer) => void;
  reject: (error: Error) => void;
};

type WorkerOk = { id: number; ok: true; digestB64: string };
type WorkerErr = { id: number; ok: false; message: string };

const MAX_WORKERS = 16;

export function scryptWorkerCount(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PASSWORD_SCRYPT_WORKERS;
  if (raw !== undefined && raw !== "") {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_WORKERS) {
      throw new Error(`PASSWORD_SCRYPT_WORKERS must be an integer from 1 to ${MAX_WORKERS}`);
    }
    return parsed;
  }
  return Math.max(1, Math.min(4, availableParallelism()));
}

export class ScryptPool {
  private readonly size = scryptWorkerCount();
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private readonly inflight = new Map<number, { worker: Worker; pending: Pending }>();
  private readonly waiting: Array<{ input: DeriveInput; pending: Pending }> = [];
  private nextId = 1;
  private started = false;
  private closed = false;

  derive(input: DeriveInput): Promise<Buffer> {
    if (this.closed) {
      return Promise.reject(new Error("scrypt pool has been closed"));
    }
    this.ensureStarted();
    return new Promise<Buffer>((resolve, reject) => {
      this.waiting.push({ input, pending: { resolve, reject } });
      this.pump();
      this.syncRef();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const stranded = [...this.waiting, ...[...this.inflight.values()].map((entry) => ({ pending: entry.pending }))];
    this.waiting.length = 0;
    this.inflight.clear();
    for (const { pending } of stranded) {
      pending.reject(new Error("scrypt pool has been closed"));
    }
    await Promise.all(
      this.workers.splice(0).map(
        (worker) =>
          new Promise<void>((resolve) => {
            worker.once("exit", () => resolve());
            void worker.terminate();
          }),
      ),
    );
    this.idle.length = 0;
  }

  /** Keep the process alive only while a hash is in flight (seed, tests, scripts). */
  private syncRef(): void {
    const busy = this.inflight.size > 0 || this.waiting.length > 0;
    for (const worker of this.workers) {
      if (busy) worker.ref();
      else worker.unref();
    }
  }

  private ensureStarted(): void {
    if (this.started) return;
    this.started = true;
    for (let i = 0; i < this.size; i += 1) {
      this.spawn();
    }
  }

  private spawn(): void {
    const worker = new Worker(WORKER_SOURCE, { eval: true });
    worker.unref();
    worker.on("message", (message: WorkerOk | WorkerErr) => this.onMessage(worker, message));
    worker.on("error", (error) => this.onWorkerFailure(worker, error));
    worker.on("exit", (code) => {
      if (this.closed || code === 0) return;
      this.onWorkerFailure(worker, new Error(`scrypt worker exited with code ${code}`));
    });
    this.workers.push(worker);
    this.idle.push(worker);
  }

  private onMessage(worker: Worker, message: WorkerOk | WorkerErr): void {
    const entry = this.inflight.get(message.id);
    if (!entry) return;
    this.inflight.delete(message.id);
    this.idle.push(worker);
    if (message.ok) {
      entry.pending.resolve(Buffer.from(message.digestB64, "base64"));
    } else {
      entry.pending.reject(new Error(message.message));
    }
    this.pump();
    this.syncRef();
  }

  private onWorkerFailure(worker: Worker, error: Error): void {
    if (this.closed) return;
    for (const [id, entry] of this.inflight) {
      if (entry.worker !== worker) continue;
      this.inflight.delete(id);
      entry.pending.reject(error);
    }
    const idleAt = this.idle.indexOf(worker);
    if (idleAt >= 0) this.idle.splice(idleAt, 1);
    const listed = this.workers.indexOf(worker);
    if (listed >= 0) this.workers.splice(listed, 1);
    void worker.terminate();
    this.spawn();
    this.pump();
    this.syncRef();
  }

  private pump(): void {
    while (this.idle.length > 0 && this.waiting.length > 0) {
      const worker = this.idle.pop();
      const job = this.waiting.shift();
      if (!worker || !job) return;
      const id = this.nextId;
      this.nextId += 1;
      this.inflight.set(id, { worker, pending: job.pending });
      worker.postMessage({
        id,
        password: job.input.password,
        saltB64: job.input.salt.toString("base64"),
        keylen: job.input.keylen,
        N: job.input.N,
        r: job.input.r,
        p: job.input.p,
        maxmem: job.input.maxmem,
      });
    }
  }
}
