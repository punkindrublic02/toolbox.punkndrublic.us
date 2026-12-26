import { fork, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const sqliteModule = require.resolve("better-sqlite3");

export class ReadQueryUnavailable extends Error {}
export class ReadQueryWarming extends Error {
  constructor(
    public readonly ids: number[],
    public readonly total: number,
  ) {
    super("Analysis cache is updating");
  }
}
type Input = {
  path: string;
  sql: string;
  params?: unknown[];
  batches?: unknown[][];
  scope?: { sql: string; params: unknown[] };
  scoredCache?: boolean;
  timeoutMs?: number;
};
type Job = {
  input: Input;
  resolve: (rows: any[]) => void;
  reject: (error: Error) => void;
  worker?: ChildProcess;
  timer?: ReturnType<typeof setTimeout>;
  done: boolean;
};

export class ReadQueryPool {
  private active = new Set<Job>();
  private waiting: Job[] = [];
  private closed = false;
  constructor(
    private readonly timeoutMs = 15000,
    private readonly concurrency = 2,
    private readonly maxWaiting = 8,
  ) {}
  query(input: Input): Promise<any[]> {
    if (this.closed || (this.active.size >= this.concurrency && this.waiting.length >= this.maxWaiting))
      return Promise.reject(new ReadQueryUnavailable("Analytics queue is busy"));
    return new Promise((resolve, reject) => {
      const job: Job = { input, resolve, reject, done: false };
      job.timer = setTimeout(
        () => this.finish(job, new ReadQueryUnavailable("Analytics query timed out")),
        Math.min(this.timeoutMs, input.timeoutMs ?? this.timeoutMs),
      );
      this.waiting.push(job);
      this.pump();
    });
  }
  private finish(job: Job, error?: Error, rows: any[] = []) {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    this.waiting = this.waiting.filter((j) => j !== job);
    if (job.worker) job.worker.kill();
    else this.active.delete(job);
    if (error) job.reject(error);
    else job.resolve(rows);
    this.pump();
  }
  private pump() {
    while (!this.closed && this.active.size < this.concurrency && this.waiting.length) {
      const job = this.waiting.shift()!;
      this.active.add(job);
      try {
        // A process can be stopped even while SQLite is inside a native call.
        // Worker.terminate() cannot reliably interrupt that native query.
        const worker = fork(new URL("./readQueryWorker.cjs", import.meta.url), [], {
          execArgv: [],
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
        job.worker = worker;
        worker.on("message", (message: any) =>
          this.finish(
            job,
            message.needsCache
              ? new ReadQueryWarming(message.needsCache, message.total)
              : message.error
                ? new Error(message.error)
                : undefined,
            message.rows,
          ),
        );
        worker.on("error", (error) => this.finish(job, error));
        worker.on("exit", () => {
          this.active.delete(job);
          job.worker = undefined;
          if (!job.done) this.finish(job, new Error("Analytics worker exited"));
          this.pump();
        });
        worker.send(
          {
            ...job.input,
            params: job.input.params ?? [],
            sqliteModule,
            timeoutMs: Math.min(this.timeoutMs, job.input.timeoutMs ?? this.timeoutMs),
            scopeModule: fileURLToPath(
              new URL("../../mcp-server/src/analyticsScope.ts", import.meta.url),
            ),
            cacheModule: fileURLToPath(new URL("./scoredCache.ts", import.meta.url)),
          },
          (error) => {
            if (error) this.finish(job, error);
          },
        );
      } catch (error) {
        this.finish(job, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
  close() {
    this.closed = true;
    const jobs = [...this.waiting, ...this.active];
    this.waiting = [];
    for (const job of jobs) this.finish(job, new ReadQueryUnavailable("Analytics stopped"));
  }
}

export const readQueries = new ReadQueryPool();
process.once("exit", () => readQueries.close());
