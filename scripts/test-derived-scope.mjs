// Copy schema and two indexed battles into a disposable database; never write the source.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { overlaySummaryQuery } from "./overlay-summary-query.mjs";
const source = new Database(process.env.STFC_TEST_SOURCE_DB ?? "data/combatlogs.db",{readonly:true,fileMustExist:true});
const root = fs.mkdtempSync(path.join(os.tmpdir(),"stfc-derived-"));
const file = path.join(root,"test.db");
const fixture = new Database(file);
let module;
const quote = name => `"${name.replaceAll('"','""')}"`;
try {
  const schema = source.prepare("SELECT name,type,sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL").all();
  for(const entry of schema.filter(x=>x.type==='table')) fixture.exec(entry.sql);
  for(const entry of schema.filter(x=>x.type==='view')) fixture.exec(entry.sql);
  const ids = source.prepare("SELECT event_id FROM stfc_parsed_battles ORDER BY event_id DESC LIMIT 2").all().map(x=>x.event_id);
  assert.equal(ids.length,2);
  const inputs = ['stfc_events','stfc_parsed_battles','stfc_parsed_events','stfc_parsed_ships','stfc_parsed_officers','stfc_parsed_battle_targets'];
  for(const name of inputs) {
    const columns = source.prepare(`PRAGMA table_info(${quote(name)})`).all().filter(x=>x.hidden!==1).map(x=>x.name);
    const key = name==='stfc_events'?'id':'event_id';
    const rows = source.prepare(`SELECT * FROM ${quote(name)} WHERE ${key} IN (?,?)`).all(...ids);
    const insert = fixture.prepare(`INSERT INTO ${quote(name)} (${columns.map(quote)}) VALUES (${columns.map(()=>'?')})`);
    fixture.transaction(()=>{for(const row of rows)insert.run(...columns.map(c=>row[c]));})();
    if(key==='event_id') fixture.exec(`CREATE INDEX IF NOT EXISTS test_${name}_event ON ${quote(name)}(event_id)`);
  }
  const expected = fixture.prepare('SELECT * FROM stfc_comparable_battles WHERE event_id=?').all(ids[0]);
  const overlaySql = overlaySummaryQuery();
  const oldOverlaySql = overlaySql.replace("WHERE event_id IN (SELECT event_id FROM recent_events)", "");
  assert.deepEqual(fixture.prepare(overlaySql).all(5), fixture.prepare(oldOverlaySql).all(5), "Bounded officer aggregation preserves overlay results");
  const scopedOverlay = fixture.prepare(overlaySummaryQuery("AND e.id = ?")).all(ids[0],5);
  assert.ok(scopedOverlay.every(row=>row.event_id===ids[0]), "Account scope is applied before selecting recent battles");
  const plan = fixture.prepare("EXPLAIN QUERY PLAN " + overlaySql).all(5).map(row=>row.detail).join("\n");
  assert.match(plan,/SEARCH stfc_parsed_officers USING INDEX/);
  console.log("Overlay query: bounded indexed crew aggregation, unchanged results and event authorization scope passed");
  fixture.close();
  process.env.DB_PATH=file;
  module = await import('../local-sync/src/db.ts');
  const t = performance.now();
  module.populateDerivedTablesForEvents([ids[0]]);
  const elapsed = Math.round(performance.now()-t);
  assert.equal(module.db.prepare('SELECT count(*) AS n FROM sqlite_temp_master').get().n,0);
  assert.equal(module.db.prepare('SELECT count(*) AS n FROM stfc_battle_quick_facts WHERE event_id=?').get(ids[0]).n,1);
  assert.equal(module.db.prepare('SELECT count(*) AS n FROM stfc_battle_quick_facts WHERE event_id=?').get(ids[1]).n,0);
  const got=module.db.prepare('SELECT * FROM stfc_comparable_battles WHERE event_id=?').all(ids[0]);
  assert.deepEqual(got,expected,'source analytics unchanged after scoped write');
  module.populateDerivedTablesForEvents([ids[1]]);
  assert.equal(module.db.prepare('SELECT count(*) AS n FROM stfc_battle_quick_facts').get().n,2);
  console.log(`Actual derived-table writer passed against two isolated battles (${elapsed} ms first refresh); production source read-only`);
}finally {
  source.close();
  if(fixture.open)fixture.close();
  module?.db.close();
  fs.rmSync(root,{recursive:true,force:true});
}
