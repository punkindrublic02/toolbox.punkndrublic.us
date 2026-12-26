import type Database from "better-sqlite3";

// Keep accepted connections waiting in memory while another SQLite writer is
// active. A successful response is sent only after the transaction commits.
export class IngestionWrites {
  private pending = 0;
  private bytes = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: Database.Database, private readonly waitMs = 30000) {}

  run<T>(write: () => T, bytes = 0): Promise<T> {
    if (this.pending >= 256 || this.bytes + bytes > 64 * 1024 * 1024)
      return Promise.reject(new Error("Ingestion buffer full; retry upload"));
    this.pending++;
    this.bytes += bytes;
    const result = this.tail.then(async () => {
      const deadline = Date.now() + this.waitMs;
      for (;;) {
        const previous = this.db.pragma("busy_timeout", { simple: true }) as number;
        try {
          this.db.pragma("busy_timeout = 0");
          return this.db.transaction(write).immediate();
        } catch (error) {
          if (!String((error as any)?.code ?? "").startsWith("SQLITE_BUSY") || Date.now() >= deadline)
            throw error;
        } finally {
          this.db.pragma(`busy_timeout = ${previous}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }).finally(() => {
      this.pending--;
      this.bytes -= bytes;
    });
    this.tail = result.catch(() => {});
    return result;
  }
}
