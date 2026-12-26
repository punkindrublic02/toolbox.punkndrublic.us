import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {crewEvidence,explainComparison} from "../local-sync/src/crewEvidence.ts";
const db = new Database(":memory:");
db.exec(`
 CREATE TABLE api_clients(id INTEGER PRIMARY KEY,is_active,battlelogs_shared);
 INSERT INTO api_clients VALUES(1,1,1),(2,1,0),(3,0,1);
 CREATE TABLE stfc_events(id INTEGER PRIMARY KEY,uploader_api_client_id);
 CREATE TABLE stfc_parsed_battle_targets(event_id,side,target_family,parsed_level);
 CREATE INDEX idx_stfc_parsed_battle_targets_family ON stfc_parsed_battle_targets(target_family,parsed_level);
 CREATE TABLE stfc_crew_scored_cache_v1(event_id,side,ship_name,ship_level,target_family,opponent_ship_level,solo_or_group,
 captain_name,bridge_crew,below_deck_crew,rounds,net_hull_damage_after_repairs,damage_dealt_per_round,
 crits_dealt,attacks_dealt,final_hhp,opponent_final_hhp,quality_bucket,battle_time,opponent_ship_name,battle_type,encounter_family);
 CREATE INDEX idx_crew_scored_event_v1 ON stfc_crew_scored_cache_v1(event_id);`);
for (let i=1;i<=8;i++){
 const level=i===8?71:72;
 db.prepare("INSERT INTO stfc_events VALUES(?,?)").run(i,i===6?2:i===7?3:1);
 db.prepare("INSERT INTO stfc_parsed_battle_targets VALUES(?,'target','polaron',?)").run(i,level);
 db.prepare(`INSERT INTO stfc_crew_scored_cache_v1 VALUES(?,'initiator','Velox',45,'polaron',?,'solo','Una','A | B',?,
  6,20,100,?,1000,10,0,'good',datetime('now'),'Polaron','hostile','hostile')`).run(i,level,i<=3?'Suder':'Troi',i<=3?815:894);
}
const filters={target:"Polaron",level:72,ship:"Velox"};
function run(scope,owner){
 const {sql,params}=crewEvidence({...filters,scope},owner);
 return db.prepare(sql).all(...params);
}
assert.throws(()=>run("mine"));
assert.equal(run("mine",2)[0].sample_size,1);
const rows=run("shared");
assert.equal(rows[0].sample_size,5);
assert.equal(rows[0].latest,null);
const response=explainComparison(rows,'rounds','Compare these and test','crit_pct');
assert.equal(response.source,"ai-guided");
assert.match(response.answer,/lower critical hit rate.*81.5% vs 89.4%/);
assert.match(response.answer,/Test Suder against Troi/);
assert.equal(explainComparison(rows,"rounds","Compare", "junk").source,"database");
assert.equal(run("mine",1)[0].latest,3);
console.log("Crew comparison scopes, level, crit direction, swap and fallback passed");
db.close();
