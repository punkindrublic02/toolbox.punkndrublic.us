const assert = require("node:assert/strict");
const {findCrews} = require("../local-sync/src/crewFinder.ts");
const battle = {
    event_id:1, player_id:"a", ship_name:"Enterprise", ship_level:60, comparison_key:"ent70",
    side:"initiator", battle_type:"armada", opponent_ship_name:"Polaron", opponent_ship_level:70,
    captain_name:"Archer", bridge_crew:"Archer | Riker | Kirk", below_deck_crew:"Scotty",
    rounds:4, damage_dealt_per_round:100, avg_overall_mitigation_pct:0.65, net_hull_damage_after_repairs:25,
    damage_exchange_ratio:3, damage_dealt_actual:400, encounter_score:10,
    final_hhp:75,target_final_hhp:0,fleet_size:1,target_start:1
};
const alt = {...battle,event_id:2,below_deck_crew:"Hugh",damage_dealt_per_round:120};
const result = findCrews(battle, [battle,alt,alt,
    {...alt,event_id:3,bridge_crew:"Kirk | Archer | Riker",damage_dealt_per_round:140,avg_overall_mitigation_pct:null},
    {...alt,event_id:4,comparison_key:"ent71"}, {...alt,event_id:5,player_id:"b"},
    {...alt,event_id:6,rounds:0}, {...alt,event_id:7,bridge_crew:"Archer"},
    {...alt,event_id:8,side:"target"}]);
assert.equal(result.options.length,2);
const [current,other]=result.options;
assert.equal(current.current,true);
assert.equal(current.count,1);
assert.equal(other.count,2);
assert.equal(other.damage,130);
assert.equal(other.mitigation,null);
assert.equal(other.below,"Hugh");
assert.equal(findCrews({...battle,opponent_ship_level:null},[alt]).options.length,0);
console.log("Crew Finder checks passed");
const {swaps}=require("../local-sync/src/crewFinder.ts");
const {fromGame,plan,candidates,encounter}=require("../local-sync/src/crewAbilities.ts");
const catalog=fromGame(require("../game-data/all.json"));
assert.equal(catalog.length,693);
const solo=encounter("Klingon Polaron Solo Squadron (70)");
const raid=encounter("Federation Polaron Raid Squadron");
const v={name:"Vengeance",art:47};
const eligible=(kind,ship=v)=>candidates(catalog,ship,kind,"balanced");
assert.ok(eligible(solo).some(a=>a.officer_name==="Planetfall M'Benga"&&a.ability_role==="bridge"));
assert.ok(!eligible(solo).some(a=>a.officer_name==="Planetfall M'Benga"&&a.ability_role==="below_decks"));
assert.ok(eligible(raid).some(a=>a.officer_name==="Planetfall M'Benga"&&a.ability_role==="below_decks"));
assert.ok(!eligible(raid).some(a=>a.officer_name==="Planetfall Una"&&a.ability_role==="captain"));
assert.ok(!eligible(solo,{art:159}).some(a=>a.text.includes("FKR")));
const picks=plan(catalog,[v,{faction:3},{faction:1}],solo,"balanced").flatMap(s=>s.picks);
assert.equal(new Set(picks.map(x=>x.officer_id)).size,picks.length);
assert.deepEqual(swaps(result.options,"damage"),[],"one or two wins are not repeatable swap evidence");
const reliable=findCrews(battle,[...Array.from({length:3},(_,i)=>({...battle,event_id:20+i})),
 ...Array.from({length:3},(_,i)=>({...alt,event_id:30+i}))]);
assert.equal(swaps(reliable.options,"damage")[0].delta,20);
assert.equal(findCrews({...battle,target_start:1},[{...alt,target_start:.063}]).options.length,1);
assert.equal(findCrews(battle,[{...alt,opponent_ship_level:71}]).options.length,1);
assert.equal(plan(catalog,[v],solo,"balanced",(_,a)=>a.officer_name==="Jason Nesmith"?1:0)[0].picks[0].officer_name,"Jason Nesmith");
console.log("Catalog, role, fleet, swap and partial-target checks passed");
const {parsedCrewSql}=require("../local-sync/src/parsedCrew.ts");
const db=new (require("better-sqlite3"))(":memory:");
db.exec(`
create table stfc_events(id integer primary key,owner);
create table stfc_parsed_battle_targets(event_id,side,loca_id,hull_id,parsed_level,target_family,parsed_name);
create table stfc_parsed_ships(event_id,ship_id integer,player_id,side,ship_name,ship_level,hull_id,max_hhp,max_shp,initial_hhp,final_hhp);
create table stfc_parsed_battles(event_id,battle_id);
create table stfc_parsed_officers(event_id,ship_id,side,officer_name,is_captain,is_bridge);
create table stfc_attack_mitigation(event_id,round_num,attacker_ship_id,defender_ship_id,actual_damage_taken,overall_mitigation_pct);
`);
for(let i=1;i<5;i++)db.exec(`
insert into stfc_events values(${i},${i===4?2:1});
insert into stfc_parsed_battle_targets values(${i},'target',97101,4,70,'polaron',null);
insert into stfc_parsed_ships values(${i},10,'a','initiator','Vengeance',75,47,100,100,100,90),(${i},0,'b','target',null,70,4,100,100,${i===1?6:100},0);
insert into stfc_parsed_battles values(${i},${i});
insert into stfc_parsed_officers values(${i},10,'initiator','Una',1,1),(${i},10,'initiator','Kirk',0,1),(${i},10,'initiator','Riker',0,1);
insert into stfc_attack_mitigation values(${i},1,'10','0',400,0.5),(${i},2,'0','10',50,0.7);
`);
const stmt=db.prepare(parsedCrewSql("AND e.owner=?"));
const recent=stmt.all(1,1,1,2);
assert.deepEqual(recent.map(r=>r.event_id),[3,1]);
assert.equal(recent[1].target_start,.06);
assert.equal(recent[0].damage_dealt_per_round,200);
assert.equal(recent[0].avg_overall_mitigation_pct,.7);
assert.equal(recent[0].final_hhp,90);
assert.equal(recent[0].target_final_hhp,0);
assert.equal(recent[0].net_hull_damage_after_repairs,10);
assert.deepEqual(stmt.all(4,1,1,2),[]);
db.exec("CREATE INDEX idx_stfc_crew_target ON stfc_parsed_battle_targets(loca_id,hull_id,parsed_level,side,event_id DESC)");
assert.deepEqual(stmt.all(1,1,1,1).map(r=>r.event_id),[1]);
assert.deepEqual(stmt.all(1,1,1,750).map(r=>r.event_id),[3,2,1]);
const planRows=db.prepare("EXPLAIN QUERY PLAN "+parsedCrewSql("AND e.owner=?")).all(1,1,1,200);
assert.ok(planRows.some(r=>r.detail.includes("idx_stfc_crew_target")&&r.detail.includes("SEARCH")));
const nextPage=db.prepare(parsedCrewSql("AND e.owner=?",true)).all(1,1,1,recent[0].crew_cursor,2);
assert.deepEqual(nextPage.map(r=>r.event_id),[2,1]);
assert.equal(nextPage[0].crew_cursor,2);
db.exec(`CREATE INDEX ships_event ON stfc_parsed_ships(event_id,side);
CREATE INDEX officers_event ON stfc_parsed_officers(event_id,ship_id);
CREATE INDEX attacks_event ON stfc_attack_mitigation(event_id);`);
db.transaction(()=>{
  for(let id=5;id<=905;id++)db.exec(`
    INSERT INTO stfc_events VALUES(${id},1);
    INSERT INTO stfc_parsed_battle_targets SELECT ${id},side,loca_id,hull_id,parsed_level,target_family,parsed_name FROM stfc_parsed_battle_targets WHERE event_id=3;
    INSERT INTO stfc_parsed_ships SELECT ${id},ship_id,player_id,side,ship_name,ship_level,hull_id,max_hhp,max_shp,initial_hhp,final_hhp FROM stfc_parsed_ships WHERE event_id=3;
    INSERT INTO stfc_parsed_battles VALUES(${id},${id});
    INSERT INTO stfc_parsed_officers SELECT ${id},ship_id,side,officer_name,is_captain,is_bridge FROM stfc_parsed_officers WHERE event_id=3;
    INSERT INTO stfc_parsed_officers VALUES(${id},10,'initiator','${id===5?'Hugh':'Scotty'}',0,0);
    INSERT INTO stfc_attack_mitigation SELECT ${id},round_num,attacker_ship_id,defender_ship_id,actual_damage_taken,overall_mitigation_pct FROM stfc_attack_mitigation WHERE event_id=3;
  `);
})();
const history=[];
let cursor;
for(let page=0;;page++){
  assert.ok(page<20,"cursor must terminate");
  const rows=db.prepare(parsedCrewSql("AND e.owner=?",cursor!==undefined)).all(3,1,1,...(cursor===undefined?[]:[cursor]),151);
  history.push(...rows.filter(r=>r.event_id!==3 || page===0));
  if(rows[0]?.crew_page_size!==150)break;
  const next=rows[0].crew_cursor;
  assert.ok(cursor===undefined || next<cursor);
  cursor=next;
}
assert.equal(new Set(history.map(r=>r.event_id)).size,904);
assert.ok(!history.some(r=>r.event_id===4),"other accounts remain excluded across all pages");
const normalized=history.map(r=>({...r,cached:true,comparison_key:"all-history"}));
const allResults=findCrews(normalized.find(r=>r.event_id===3),normalized);
assert.ok(allResults.options.some(r=>r.below==='Hugh'&&r.example===5),"crew observed beyond the old 750-run cutoff must be compared");
db.exec(`UPDATE stfc_parsed_ships SET final_hhp=5 WHERE event_id=3 AND side='target';
INSERT INTO stfc_parsed_ships VALUES(3,12,'b','target',NULL,70,4,100,100,100,-10);`);
assert.equal(stmt.all(3,1,1,1)[0].target_final_hhp,5);
db.exec("UPDATE stfc_parsed_ships SET final_hhp=NULL WHERE event_id=3 AND ship_id=12");
assert.equal(stmt.all(3,1,1,1)[0].target_final_hhp,null);
db.close();
console.log("Parsed battle scoping and selected event checks passed");
console.log("All-history paging includes 904 authorized runs and the older alternative crew beyond 750");
