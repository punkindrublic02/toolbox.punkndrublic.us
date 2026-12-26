import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import Database from "better-sqlite3";
import { ReadQueryPool, ReadQueryUnavailable } from "../local-sync/src/readQueries.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "stfc-read-queries-"));
const file = path.join(root, "fixture.db");
const db = new Database(file);
db.exec(
  "CREATE TABLE crews(owner TEXT,name TEXT);INSERT INTO crews VALUES('a','Alpha'),('b','Beta');",
);
db.exec(`CREATE TABLE stfc_events(id INTEGER PRIMARY KEY,owner TEXT);
  CREATE TABLE stfc_parsed_events(event_id INTEGER,value INTEGER);
  INSERT INTO stfc_events VALUES(1,'a'),(2,'b');
  INSERT INTO stfc_parsed_events VALUES(1,10),(1,20),(2,999);
  CREATE VIEW totals AS SELECT event_id,sum(value) AS total FROM stfc_parsed_events GROUP BY event_id;
  CREATE VIEW scores AS SELECT event_id,total*2 AS score FROM totals;`);
db.close();
const pool = new ReadQueryPool();
try {
  assert.deepEqual(
    await pool.query({ path: file, sql: "SELECT name FROM crews WHERE owner=?", params: ["a"] }),
    [{ name: "Alpha" }],
  );
  assert.deepEqual(
    await pool.query({
      path: file,
      sql: "SELECT name FROM crews WHERE owner=?",
      batches: [["a"], ["b"]],
    }),
    [[{ name: "Alpha" }], [{ name: "Beta" }]],
  );
  await assert.rejects(
    pool.query({ path: file, sql: "DELETE FROM crews RETURNING name" }),
    /readonly|read-only/i,
  );
  assert.deepEqual(
    await pool.query({
      path: file,
      sql: "SELECT * FROM scores",
      scope: { sql: "SELECT id AS event_id FROM main.stfc_events WHERE owner=?", params: ["a"] },
    }),
    [{ event_id: 1, score: 60 }],
  );
  assert.deepEqual(
    await pool.query({
      path: file,
      sql: "SELECT * FROM scores",
      scope: {
        sql: "SELECT id AS event_id FROM main.stfc_events WHERE owner=?",
        params: ["nobody"],
      },
    }),
    [],
  );
} finally {
  pool.close();
}

const slow = new ReadQueryPool(300, 1, 1);
const server = http.createServer((_req, res) => res.end("ok"));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const query = slow.query({
    path: file,
    sql: `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1000000000) SELECT sum(x) FROM n`,
  });
  const rejected = assert.rejects(query, ReadQueryUnavailable);
  await new Promise((resolve) => setTimeout(resolve, 70));
  const before = performance.now();
  assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}`)).text(), "ok");
  assert.ok(performance.now() - before < 200, "heavy SQLite query must not stall HTTP");
  await rejected;
} finally {
  slow.close();
  await new Promise((resolve) => server.close(resolve));
}
await new Promise((resolve) => setTimeout(resolve, 300));
assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(
  "Analytics read-only execution, parameter scoping, batch results, native query timeout and HTTP isolation passed",
);
