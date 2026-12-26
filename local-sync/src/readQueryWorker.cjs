process.once("message", (input) => {
  // Remain bounded even if the API parent exits while SQLite is in native code.
  const { Worker } = require("node:worker_threads");
  const watchdog = new Worker(
    `const {workerData}=require('node:worker_threads');
    setTimeout(()=>process.kill(process.pid,'SIGKILL'),workerData);`,
    { eval: true, workerData: Math.max(100, Number(input.timeoutMs) || 15000) },
  );
  watchdog.unref();
  let db;
  try {
    const Database = require(input.sqliteModule);
    db = new Database(input.path, { readonly: true, fileMustExist: true, timeout: 500 });
    db.pragma("cache_size=-16000");
    db.exec("BEGIN");
    if (input.scope) {
      require("tsx/cjs");
      const { scopeAnalyticsToEvents } = require(input.scopeModule);
      const ids = db
        .prepare(input.scope.sql)
        .all(...input.scope.params)
        .map((row) => row.event_id);
      if (!ids.length) {
        process.send({ rows: input.batches ? input.batches.map(() => []) : [] });
        return;
      }
      // TEMP objects are connection-local; the main database remains read-only.
      if (input.scoredCache) {
        const { missingScoreEvents, SCORE_CACHE } = require(input.cacheModule);
        const missing = missingScoreEvents(db, ids);
        if (missing.length) {
          process.send({ needsCache: missing, total: ids.length });
          return;
        }
        db.exec("CREATE TEMP TABLE api_analysis_ids(event_id INTEGER PRIMARY KEY)");
        const insert = db.prepare("INSERT OR IGNORE INTO api_analysis_ids VALUES(?)");
        for (const id of ids) insert.run(id);
        db.exec(`CREATE TEMP VIEW stfc_encounter_scored_battles AS SELECT c.* FROM main.${SCORE_CACHE} c
          JOIN api_analysis_ids wanted ON wanted.event_id=c.event_id`);
      } else scopeAnalyticsToEvents(db, ids);
    }
    db.pragma("query_only=ON");
    const statement = db.prepare(input.sql);
    const rows = input.batches
      ? input.batches.map((params) => statement.all(...params))
      : statement.all(...input.params);
    process.send({ rows });
  } catch (error) {
    process.send({ error: String(error.message) });
  } finally {
    if (db) db.close();
    void watchdog.terminate();
    process.disconnect();
  }
});
