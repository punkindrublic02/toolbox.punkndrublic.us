require("tsx/cjs");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const Database = require("better-sqlite3");
const {
  refreshScoreCache,
  missingScoreEvents,
  SCORE_CACHE,
} = require("../local-sync/src/scoredCache.ts");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "stfc-scores-")),
  file = path.join(root, "test.db");
const db = new Database(file);
try {
  db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE stfc_events(id INTEGER PRIMARY KEY,raw_json TEXT);
        CREATE TABLE stfc_parsed_battles(event_id INTEGER PRIMARY KEY);
        CREATE TABLE stfc_parsed_events(event_id INTEGER,value INTEGER);
        INSERT INTO stfc_events VALUES(1,'{}'),(2,'{}');
        INSERT INTO stfc_parsed_battles VALUES(1),(2);
        INSERT INTO stfc_parsed_events VALUES(1,10),(1,20),(2,999);
        CREATE VIEW stfc_encounter_scored_battles AS SELECT event_id,'ship' AS ship_id,'initiator' AS side,
            'player' AS player_id,'2026-12-23' AS battle_time,sum(value)*2 AS encounter_score
            FROM stfc_parsed_events GROUP BY event_id;`);
  assert.deepEqual(missingScoreEvents(db, [1, 2]), [1, 2]);
  assert.equal(refreshScoreCache(db, file, [1, 2]).refreshed, 2);
  assert.deepEqual(missingScoreEvents(db, [1, 2]), []);
  assert.equal(
    db.prepare(`SELECT encounter_score FROM ${SCORE_CACHE} WHERE event_id=1`).get().encounter_score,
    60,
  );
  db.exec(
    "UPDATE stfc_parsed_events SET value=100 WHERE event_id=1;UPDATE stfc_parsed_battles SET event_id=1 WHERE event_id=1;",
  );
  assert.deepEqual(missingScoreEvents(db, [1, 2]), [1]);
  refreshScoreCache(db, file, [1, 2]);
  assert.equal(
    db.prepare(`SELECT encounter_score FROM ${SCORE_CACHE} WHERE event_id=1`).get().encounter_score,
    400,
  );
  assert.equal(
    db.prepare(`SELECT encounter_score FROM ${SCORE_CACHE} WHERE event_id=2`).get().encounter_score,
    1998,
  );
  db.exec("UPDATE stfc_events SET raw_json='changed' WHERE id=2;");
  assert.deepEqual(missingScoreEvents(db, [1, 2]), [2]);
} finally {
  db.close();
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(
  "Exact score materialization, per-event isolation, parser/source invalidation and freshness passed",
);
