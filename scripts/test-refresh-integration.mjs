import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { MaintenanceRunner } from "../local-sync/src/maintenance.ts";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "stfc-refresh-integration-"));
process.env.DB_PATH = path.join(root, "test.db");
process.env.STFC_REFRESH_DERIVED_ON_START = "false";
const module = await import("../local-sync/src/db.ts");
const runner = new MaintenanceRunner();
try {
  module.initDb();
  const source = new Database(process.env.STFC_TEST_SOURCE_DB ?? "data/combatlogs.db", {
    readonly: true,
    fileMustExist: true,
  });
  let raw;
  try {
    raw = source
      .prepare(
        "SELECT raw_json FROM stfc_events WHERE id=(SELECT MAX(event_id) FROM stfc_parsed_battles)",
      )
      .get().raw_json;
    for (const name of ["entities", "stfc_loca"]) {
      if (!module.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name))
        module.db.exec(source.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name).sql);
    }
  } finally {
    source.close();
  }
  const id = Number(
    module.db
      .prepare(
        "INSERT INTO stfc_events(type,timestamp,raw_json) VALUES('battlelog',CURRENT_TIMESTAMP,?)",
      )
      .run(raw).lastInsertRowid,
  );
  const result = await runner.parseEvents([id]);
  assert.equal(result.parsed, 1, JSON.stringify(result));
  const n = (table) =>
    module.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE event_id=?`).get(id).n;
  assert.equal(n("stfc_parsed_battles"), 1);
  assert.equal(n("stfc_battle_quick_facts"), 1, "automatic parse must refresh stored quick facts");
  assert.ok(n("stfc_recent_ship_builds") > 0, "automatic parse must refresh stored officer builds");
  assert.equal(
    n("stfc_crew_scored_cache_state_v1"),
    1,
    "automatic parse must complete score coverage",
  );
  assert.ok(n("stfc_crew_scored_cache_v1") > 0);
  module.db
    .prepare("UPDATE stfc_parsed_battles SET parsed_at=CURRENT_TIMESTAMP WHERE event_id=?")
    .run(id);
  assert.equal(n("stfc_battle_quick_facts"), 0);
  assert.equal(n("stfc_crew_scored_cache_state_v1"), 0);
  await runner.repair(8);
  assert.equal(n("stfc_battle_quick_facts"), 1, "durable repair must recover missed refreshes");
  assert.equal(n("stfc_crew_scored_cache_state_v1"), 1);
  console.log(
    "Actual automatic parse -> stored quick facts/builds/scores -> invalidation -> repair passed",
  );
} finally {
  runner.close();
  module.db.close();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
