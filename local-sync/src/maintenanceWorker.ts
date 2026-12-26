import "./env";
import { db, populateDerivedTablesForEvents } from "./db";
import { parseBatch } from "./parseAndStore";
import { refreshScoreCache } from "./scoredCache";
import { DB_PATH } from "./db";
import { DerivedRefreshCandidates } from "./derivedRefresh";
import { Worker } from "node:worker_threads";

// A blocked native SQLite call cannot handle disconnects or JS timers. The
// independent watchdog prevents an orphaned maintenance writer retaining locks.
const watchdog = new Worker(`
  const {parentPort,workerData}=require('node:worker_threads');
  let timer;
  parentPort.on('message',ms=>{
    clearTimeout(timer);
    if(ms)timer=setTimeout(()=>process.kill(process.pid,'SIGKILL'),ms);
  });
  setInterval(()=>{
    try{process.kill(workerData,0)}catch{process.kill(process.pid,'SIGKILL')}
  },1000);
`,{eval:true,workerData:process.ppid});
watchdog.unref();

const repairCandidates = new DerivedRefreshCandidates(db);
function refresh(ids: number[]) {
  if (!ids.length) return;
  populateDerivedTablesForEvents(ids);
  refreshScoreCache(db, DB_PATH, ids);
}
async function parseAndRefresh(limit: number, ids?: number[]) {
  const result = await parseBatch(limit, true, ids);
  refresh(result.results.filter(row => row.ok).map(row => row.id));
  return result;
}

process.on("message", async (task: any) => {
  watchdog.postMessage(Math.max(100,Number(task.timeoutMs)||120000));
  try {
    let result;
    if (task.kind === "repair") {
      const batch = repairCandidates.next(task.limit ?? 8);
      try { refresh(batch.ids); }
      catch (error) { repairCandidates.retry(batch.ids); throw error; }
      result = { refreshed: batch.ids.length, scanned: batch.scanned };
    } else if (task.kind === "score-cache") {
      result = refreshScoreCache(db, DB_PATH, task.ids);
    } else if (task.kind === "activity") {
      const update = db.prepare(`UPDATE api_clients SET last_seen_at=? WHERE id=?
        AND (last_seen_at IS NULL OR last_seen_at < ?)`);
      db.transaction(() => {
        for (const id of task.ids) update.run(task.at, id, task.at);
      })();
      result = { updated: task.ids.length };
    } else if (task.kind === "parse-events") {
      result = { scanned: 0, parsed: 0, failed: 0, results: [] as any[] };
      for (let i = 0; i < task.ids.length; i += 16) {
        const batch = await parseAndRefresh(16, task.ids.slice(i, i + 16));
        result.scanned += batch.scanned;
        result.parsed += batch.parsed;
        result.failed += batch.failed;
        result.results.push(...batch.results);
      }
    } else
      result =
        task.kind === "parse"
          ? await parseAndRefresh(task.limit)
          : task.kind === "derived"
            ? (() => {
                for (let i = 0; i < task.ids.length; i += 8)
                  populateDerivedTablesForEvents(task.ids.slice(i, i + 8));
              })()
            : (() => {
                throw Error("Unknown maintenance job");
              })();
    process.send?.({ id: task.id, result });
  } catch (error) {
    process.send?.({
      id: task.id,
      error: error instanceof Error ? error.message : "Maintenance failed",
    });
  } finally {
    watchdog.postMessage(0);
  }
});
process.once("disconnect", () => process.exit(0));
