import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { MaintenanceRunner } from "../local-sync/src/maintenance.ts";
import { ParseCandidates } from "../local-sync/src/parseCandidates.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "stfc-maintenance-"));
const file = path.join(root, "test.db");
const db = new Database(file);
db.exec(`CREATE TABLE stfc_events(id INTEGER PRIMARY KEY,type TEXT,battle_id TEXT,raw_json TEXT);
    CREATE TABLE stfc_parsed_battles(event_id INTEGER PRIMARY KEY);
    CREATE TABLE api_clients(id INTEGER PRIMARY KEY,last_seen_at TEXT);
    INSERT INTO api_clients(id) VALUES(7);`);
const insert = db.prepare("INSERT INTO stfc_events VALUES(?,?,NULL,?)");
for (let id = 1; id <= 10; id++) insert.run(id, "battlelog", "{}");
db.prepare("INSERT INTO stfc_parsed_battles VALUES(?)").run(2);
const candidates = new ParseCandidates(db, 3);
assert.deepEqual(
  candidates.next(1).rows.map((x) => x.id),
  [1],
);
assert.deepEqual(
  candidates.next(1).rows.map((x) => x.id),
  [3],
);
assert.deepEqual(
  candidates.next(2).rows.map((x) => x.id),
  [4, 5],
);
const plan = db
  .prepare("EXPLAIN QUERY PLAN SELECT id FROM stfc_events WHERE id > ? ORDER BY id LIMIT ?")
  .all(0, 128);
assert.match(plan.map((x) => x.detail).join(" "), /SEARCH.*PRIMARY KEY/);
db.close();

const runner = new MaintenanceRunner(new URL("./fixtures/maintenance-worker.mjs", import.meta.url));
const server = http.createServer((_req, res) => res.end("ok"));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const parse = runner.parse(1);
  assert.equal(runner.parse(1), parse, "concurrent parse schedulers share one job");
  const derived = runner.derived([2, 3]);
  assert.equal(runner.derived([3, 4]), derived, "queued derived jobs coalesce");
  await once(runner.child, "message");
  const started = performance.now();
  const response = await fetch(`http://127.0.0.1:${server.address().port}`);
  assert.equal(await response.text(), "ok");
  assert.ok(performance.now() - started < 400, "blocked maintenance must not block HTTP");
  await parse;
  assert.deepEqual((await derived).ids, [2, 3, 4]);
  const long = runner.scoreCache(Array.from({length:40},(_,i)=>i+1));
  const urgent = runner.activity(7);
  await urgent;
  assert.ok(runner.current || runner.queued.length, "large score fills yield to other maintenance tasks");
  assert.deepEqual((await long).ids,Array.from({length:40},(_,i)=>i+1),"chunking preserves every requested historical battle");
} finally {
  runner.close();
  await new Promise((resolve) => server.close(resolve));
}

const timed = new MaintenanceRunner(
  new URL("./fixtures/maintenance-worker.mjs", import.meta.url),
  50,
);
try {
  await assert.rejects(timed.parse(1), /Maintenance timed out/);
} finally {
  timed.close();
}

process.env.DB_PATH = file;
const real = new MaintenanceRunner();
try {
  const first = await real.parse(1);
  assert.equal(first.scanned, 1);
  assert.equal(first.failed, 1);
  const second = await real.parse(1);
  assert.equal(second.results[0].id, 3, "malformed event must not starve later events");
  const recent = await real.parseEvents([9, 10]);
  assert.equal(recent.scanned, 2, "new imports bypass the historical cursor");
  const third = await real.parse(1);
  assert.equal(third.results[0].id, 4, "priority imports must not move the catch-up cursor");
  await real.activity(7);
  const read = new Database(file, { readonly: true });
  try {
    assert.ok(
      Number.isFinite(
        Date.parse(
          read.prepare("SELECT last_seen_at FROM api_clients WHERE id=7").get().last_seen_at,
        ),
      ),
    );
  } finally {
    read.close();
  }
} finally {
  real.close();
}
// Windows may release a child process's SQLite handles asynchronously.
await new Promise((resolve) => setTimeout(resolve, 300));
assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(
  "Maintenance isolation, HTTP responsiveness, deduplication, bounded scans and malformed-row progress passed",
);
