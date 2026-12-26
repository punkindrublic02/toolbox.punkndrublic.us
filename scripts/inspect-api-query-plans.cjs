const Database = require("better-sqlite3");
require("tsx/cjs");
require("../local-sync/src/env.ts");
const db = new Database(process.env.DB_PATH, {
  readonly: true,
  fileMustExist: true,
  timeout: 1000,
});
try {
  for (const table of ["stfc_events", "stfc_parsed_battles", "stfc_quick_scans"]) {
    console.log(table, db.prepare(`PRAGMA index_list(${table})`).all());
  }
  console.log(
    "Catch-up plan",
    db
      .prepare(
        `EXPLAIN QUERY PLAN
        SELECT e.id,e.raw_json FROM stfc_events e LEFT JOIN stfc_parsed_battles pb ON pb.event_id=e.id
        WHERE pb.event_id IS NULL AND (e.type='battlelog' OR e.battle_id IS NOT NULL
        OR e.raw_json LIKE '%"battle_log"%' OR e.raw_json LIKE '%"battleLog"%') ORDER BY e.id ASC LIMIT 1`,
      )
      .all(),
  );
} finally {
  db.close();
}
