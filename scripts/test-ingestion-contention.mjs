import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { createRequire } from "node:module";
import Database from "better-sqlite3";
import { IngestionWrites } from "../local-sync/src/ingestionWrites.ts";
import { scopeAnalyticsToEvents } from "../mcp-server/src/analyticsScope.ts";

const require = createRequire(import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "stfc-contention-"));
const file = path.join(root, "test.db");
const db = new Database(file);
try {
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE uploads(id INTEGER PRIMARY KEY);
    CREATE TABLE inputs(event_id INTEGER,value INTEGER);
    CREATE INDEX inputs_event ON inputs(event_id);
    CREATE TABLE output(event_id INTEGER PRIMARY KEY,total INTEGER);
    INSERT INTO inputs VALUES(1,10),(1,20),(2,999);
    CREATE VIEW totals AS SELECT event_id,sum(value) AS total FROM inputs GROUP BY event_id;`);
  const cleanup = scopeAnalyticsToEvents(db, [1], new Set(["inputs"]));
  db.transaction(() => db.exec("INSERT INTO output SELECT * FROM totals")).immediate();
  assert.deepEqual(db.prepare("SELECT * FROM output").all(), [{event_id: 1,total: 30}]);
  cleanup();
  assert.equal(db.prepare("SELECT count(*) AS n FROM totals").get().n, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_temp_master").get().n, 0);
  // Scoping can be repeated on the parser connection, including inside its transaction.
  db.transaction(() => {
    const done = scopeAnalyticsToEvents(db, [2], new Set(["inputs"]));
    try { db.exec("INSERT OR REPLACE INTO output SELECT * FROM totals"); }
    finally { done(); }
  }).immediate();
  assert.equal(db.prepare("SELECT total FROM output WHERE event_id=2").get().total,999);

  const worker = new Worker(`
    const {parentPort,workerData}=require('node:worker_threads');
    const Database=require(workerData.module);
    const db=new Database(workerData.file);
    db.exec('BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500);
    db.exec('COMMIT');db.close();
  `, {eval:true,workerData:{file,module:require.resolve("better-sqlite3")}});
  const exit = once(worker,"exit");
  await once(worker,"message");
  const writes = new IngestionWrites(db,3000);
  const insert = db.prepare("INSERT INTO uploads VALUES(?)");
  let responsive = false;
  setTimeout(() => { responsive = true; },25);
  await Promise.all(Array.from({length:100},(_,id) => writes.run(() => insert.run(id),100)));
  await exit;
  assert.ok(responsive,"waiting for a writer must yield to HTTP and other work");
  assert.equal(db.prepare("SELECT count(*) AS n FROM uploads").get().n,100);
  assert.equal(db.pragma("busy_timeout",{simple:true}),5000);
  let first = true;
  await writes.run(() => {
    insert.run(101);
    if(first) {first=false;throw Object.assign(new Error("busy"),{code:"SQLITE_BUSY"});}
  });
  assert.equal(db.prepare("SELECT count(*) AS n FROM uploads WHERE id=101").get().n,1);
  await assert.rejects(writes.run(() => {throw Error("invalid payload");}),/invalid payload/);
  await writes.run(() => insert.run(102));
  assert.equal(db.prepare("SELECT count(*) AS n FROM uploads").get().n,102);
  await assert.rejects(writes.run(() => {},65*1024*1024),/buffer full/);
} finally {
  db.close();
  fs.rmSync(root,{recursive:true,force:true});
}
console.log("Contention: 100 queued uploads committed once, event loop responsive, rollback/retry, bounded memory, scoped derived writes and cleanup passed");
