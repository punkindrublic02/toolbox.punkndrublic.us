import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  DerivedRefreshCandidates,
  installDerivedInvalidation,
} from "../local-sync/src/derivedRefresh.ts";
const db = new Database(":memory:");
try {
  db.exec(`CREATE TABLE stfc_parsed_battles(event_id INTEGER PRIMARY KEY,parsed_at TEXT);
    CREATE TABLE stfc_battle_quick_facts(event_id INTEGER PRIMARY KEY,updated_at TEXT);
    CREATE TABLE stfc_recent_ship_builds(event_id INTEGER);
    CREATE INDEX builds_event ON stfc_recent_ship_builds(event_id);
    CREATE TABLE stfc_crew_scored_cache_state_v1(event_id INTEGER PRIMARY KEY);
    INSERT INTO stfc_parsed_battles VALUES(1,'2026-12-23 01:00:00'),(2,'2026-12-23 02:00:00'),(3,'2026-12-23 03:00:00');
    INSERT INTO stfc_battle_quick_facts VALUES(1,'2026-12-23 01:00:00'),(2,'2026-12-23 01:00:00');
    INSERT INTO stfc_recent_ship_builds VALUES(1),(2);
    INSERT INTO stfc_crew_scored_cache_state_v1 VALUES(1);`);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all();
  installDerivedInvalidation(db);
  assert.deepEqual(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(),
    tables,
  );
  const cursor = new DerivedRefreshCandidates(db, 2);
  assert.deepEqual(cursor.next(1).ids, [2], "stale derived rows are repairable without reparsing");
  cursor.retry([2]);
  assert.deepEqual(cursor.next(1).ids, [2], "failed repairs are retried");
  assert.deepEqual(cursor.next(1).ids, [3]);
  db.exec("UPDATE stfc_parsed_battles SET parsed_at=parsed_at WHERE event_id=1");
  assert.equal(
    db.prepare("SELECT count(*) n FROM stfc_battle_quick_facts WHERE event_id=1").get().n,
    0,
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM stfc_recent_ship_builds WHERE event_id=1").get().n,
    0,
  );
  db.exec("INSERT INTO stfc_battle_quick_facts VALUES(1,'2026-12-23 01:00:00')");
  assert.throws(
    () =>
      db.transaction(() => {
        db.exec("UPDATE stfc_parsed_battles SET parsed_at=parsed_at WHERE event_id=1");
        throw Error("parse failed");
      })(),
    /parse failed/,
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM stfc_battle_quick_facts WHERE event_id=1").get().n,
    1,
    "failed reparses roll back invalidation",
  );
  const restarted = new DerivedRefreshCandidates(db, 2);
  db.exec("DELETE FROM stfc_crew_scored_cache_state_v1 WHERE event_id=1");
  assert.deepEqual(restarted.next(1).ids, [1], "missing scores also trigger catch-up");
  assert.equal(db.prepare("SELECT count(*) n FROM stfc_parsed_battles").get().n, 3);
} finally {
  db.close();
}
console.log(
  "Existing-table refresh: missing/stale summaries, score gaps, retry, reparse invalidation, rollback and restart recovery passed",
);
