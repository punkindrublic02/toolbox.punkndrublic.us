import { fork, type ChildProcess } from "node:child_process";

type Task = {
  id: number;
  kind: "parse" | "parse-events" | "derived" | "activity" | "score-cache" | "repair";
  limit?: number;
  ids?: number[];
  at?: string;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  promise: Promise<any>;
  accumulated?: any;
};

// SQLite and the frontend parser are synchronous. Never execute automatic
// catch-up/derived work on the thread serving authentication and crew requests.
export class MaintenanceRunner {
  private child?: ChildProcess;
  private current?: Task;
  private queued: Task[] = [];
  private sequence = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private startedAt = 0;
  private lastFailure?: string;
  private lastCompleted?: {kind: Task["kind"]; at: string};
  constructor(
    private readonly entry = new URL("./maintenanceWorker.ts", import.meta.url),
    private readonly timeoutMs = 120000,
  ) {}

  parse(limit: number) {
    const existing =
      this.current?.kind === "parse" ? this.current : this.queued.find((t) => t.kind === "parse");
    return existing?.promise ?? this.enqueue("parse", { limit });
  }
  status() {
    return {
      active: this.current ? {kind:this.current.kind, remaining:this.current.ids?.length ?? 0,
        elapsed_ms:Date.now()-this.startedAt} : null,
      queued: this.queued.map(task=>({kind:task.kind,remaining:task.ids?.length ?? 0})),
      last_completed:this.lastCompleted,
      last_failure:this.lastFailure,
    };
  }
  derived(ids: number[]) {
    return this.coalesce("derived", ids);
  }
  repair(limit = 8) {
    const existing = this.current?.kind === "repair" ? this.current : this.queued.find(t=>t.kind === "repair");
    return existing?.promise ?? this.enqueue("repair", {limit});
  }
  parseEvents(ids: number[]) {
    return this.coalesce("parse-events", ids);
  }
  activity(id: number) {
    return this.coalesce("activity", [id]);
  }
  scoreCache(ids: number[]) {
    return this.coalesce("score-cache", ids);
  }
  private coalesce(kind: "derived" | "parse-events" | "activity" | "score-cache", ids: number[]) {
    const existing = this.queued.find((t) => t.kind === kind);
    if (existing) {
      existing.ids = [...new Set([...(existing.ids ?? []), ...ids])];
      if (kind === "activity") existing.at = new Date().toISOString();
      return existing.promise;
    }
    return this.enqueue(kind, { ids: [...new Set(ids)], at: new Date().toISOString() });
  }
  private enqueue(kind: Task["kind"], fields: Partial<Task>) {
    let resolve!: Task["resolve"], reject!: Task["reject"];
    const promise = new Promise<any>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const task = { id: ++this.sequence, kind, ...fields, resolve, reject, promise };
    if (kind === "parse-events" || kind === "score-cache") this.queued.unshift(task);
    else this.queued.push(task);
    this.pump();
    return promise;
  }
  private fail(error: Error) {
    this.lastFailure = error.message;
    clearTimeout(this.timer);
    const tasks = [...(this.current ? [this.current] : []), ...this.queued];
    this.current = undefined;
    this.queued = [];
    const child = this.child;
    this.child = undefined;
    child?.kill();
    for (const task of tasks) task.reject(error);
  }
  private pump() {
    if (this.current || !this.queued.length) return;
    try {
      if (!this.child) {
        const child = fork(this.entry, [], {
          execArgv: ["--import", "tsx"],
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        this.child = child;
        child.on("message", (message: any) => {
          if (this.child !== child || !this.current || message?.id !== this.current.id) return;
          clearTimeout(this.timer);
          const task = this.current!;
          this.current = undefined;
          if (message.error) {
            this.lastFailure = String(message.error);
            task.reject(new Error(String(message.error)));
          }
          else {
            this.lastCompleted = {kind:task.kind,at:new Date().toISOString()};
            if (message.result && typeof message.result === "object") {
              task.accumulated ??= {};
              for (const [key,value] of Object.entries(message.result)) {
                if (typeof value === "number") task.accumulated[key] = (task.accumulated[key] ?? 0) + value;
                else if (Array.isArray(value)) task.accumulated[key] = [...(task.accumulated[key] ?? []), ...value];
                else task.accumulated[key] = value;
              }
            }
            if (task.ids?.length) this.queued.push(task);
            else task.resolve(task.accumulated ?? message.result);
          }
          this.pump();
        });
        child.on("error", (error) => {
          if (this.child === child) this.fail(error);
        });
        child.on("exit", () => {
          if (this.child === child) this.fail(new Error("Maintenance process exited"));
        });
      }
      this.current = this.queued.shift()!;
      this.startedAt = Date.now();
      const { id, kind, limit, at } = this.current;
      // Large history requests yield between small commits so ingestion, new
      // parses and client activity are not starved by one cache warm-up.
      const ids = this.current.ids?.splice(0, kind === "activity" ? 128 : 16);
      this.timer = setTimeout(
        () => this.fail(new Error("Maintenance timed out; API remains available")),
        this.timeoutMs,
      );
      const child = this.child;
      child.send({ id, kind, limit, ids, at, timeoutMs:this.timeoutMs }, (error) => {
        if (error && this.child === child) this.fail(error);
      });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }
  close() {
    this.fail(new Error("Maintenance stopped"));
  }
}

export const maintenance = new MaintenanceRunner();
process.once("exit", () => maintenance.close());
