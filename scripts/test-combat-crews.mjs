import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  analyzeCombatCrews,
  explainCombat,
  abilityRestriction,
} from "../local-sync/src/combatCrewAnalysis.ts";
import { parsedCrewSql } from "../local-sync/src/parsedCrew.ts";
const rounds = [
  {
    round: 1,
    dealt: 100,
    taken: 120,
    hull: 60,
    polaron: 100,
    polaronBlocked: 10,
    repair: 0,
    shots: 2,
    crits: 0,
  },
];
const current = {
  event_id: 100,
  battle_id: "100",
  ship_id: "10",
  player_id: "a",
  side: "initiator",
  hull_id: 47,
  ship_name: "Vengeance",
  ship_level: 75,
  loca_id: 9,
  opponent_hull_id: 4,
  opponent_ship_level: 71,
  opponent_ship_name: "Klingon Polaron Prototype",
  fleet_size: 1,
  target_start: 1,
  max_hhp: 100,
  initial_hhp: 100,
  final_hhp: 0,
  target_final_hhp: 80,
  max_shp: 50,
  captain_name: "Current Captain",
  bridge_crew: "Current A | Current B",
  below_deck_crew: "Current Below",
  combat_rounds: JSON.stringify(rounds),
  firing_pattern: JSON.stringify([
    { round: 1, index: 4, direction: "incoming", weapon: "Polaron Cannon", damage: 120 },
  ]),
  ability_triggers: JSON.stringify([
    { round: 1, officer: "Current Captain", count: 1, firstIndex: 1 },
  ]),
  officer_context: "[]",
};
const winner = {
  ...current,
  player_id: "b",
  captain_name: "Winning Captain",
  bridge_crew: "Winning A | Winning B",
  below_deck_crew: "Winning Below",
  final_hhp: 80,
  target_final_hhp: 0,
  combat_rounds: JSON.stringify([
    { ...rounds[0], dealt: 150, taken: 20, hull: 20, polaronBlocked: 80 },
  ]),
};
const wins = Array.from({ length: 4 }, (_, i) => ({
  ...winner,
  event_id: i + 1,
  battle_id: String(i + 1),
}));
const trialWins = Array.from({ length: 3 }, (_, i) => ({
  ...winner,
  event_id: i + 10,
  battle_id: String(i + 10),
  below_deck_crew: "Defense Test",
  final_hhp: 65,
}));
const catalog = [
  {
    officer_id: 12,
    officer_name: "Defense Test",
    ability_role: "below_decks",
    ability_name: "Polaron Defense",
    ability_text:
      "Increases your Polaron Mitigation against FKR Hostiles on FKR ships or the U.S.S. Vengeance.",
  },
];
const result = analyzeCombatCrews(
  current,
  [
    ...wins,
    ...trialWins,
    { ...winner, event_id: 20, battle_id: "20", opponent_ship_level: 70 },
    ...wins,
  ],
  catalog,
  { name: "Vengeance", faction: 0, art: 47 },
);
assert.equal(result.coverage.encounters, 8, "exact target level and duplicate uploads respected");
assert.equal(
  result.best.crew.captain,
  "Winning Captain",
  "all officers may differ, and other authorized players are included",
);
assert.equal(result.best.samePlayer, false);
assert.equal(result.best.wins, 4);
assert.equal(result.trial.crew.below, "Defense Test");
assert.match(result.trial.reason, /Polaron/);
assert.match(result.comparisons.join(" "), /80.0%/);
assert.ok(result.selected.observations.some((s) => s.includes("precedes an incoming shot")));
assert.equal(result.selected.weakness, "polaron");
const recordedGroup = (count, first, cap, cost, roundCount) =>
  Array.from({ length: count }, (_, i) => ({
    ...winner,
    event_id: first + i,
    battle_id: String(first + i),
    captain_name: cap,
    final_hhp: 100 - cost,
    combat_rounds: JSON.stringify(
      Array.from({ length: roundCount }, (_, j) => ({
        ...rounds[0],
        round: j + 1,
        polaronBlocked: 0,
      })),
    ),
  }));
const allGroups = [
  ...recordedGroup(16, 200, "Large clean sample", 4.03, 5),
  ...recordedGroup(3, 300, "Lower hull cost", 2.86, 4),
  ...recordedGroup(13, 400, "Fast kills", 4.34, 3),
];
assert.equal(
  analyzeCombatCrews(current, allGroups, []).best.crew.captain,
  "Lower hull cost",
  "sample size must not override better repeatable farming performance",
);
assert.equal(
  analyzeCombatCrews(current, allGroups, [], undefined, "speed").best.crew.captain,
  "Fast kills",
  "speed and hull cost are distinct objectives",
);
const target = current.opponent_ship_name;
const restrictedAbility = {
  ...catalog[0],
  officer_name: "Planetfall Ortegas",
  ability_text: "Increases your Infusion Capacitors on FKR ships against FKR Armadas.",
};
assert.match(abilityRestriction(restrictedAbility, target), /Armadas/);
assert.match(
  abilityRestriction(
    {
      ...restrictedAbility,
      ability_text:
        "Increases Infusion Capacitors against Solo Outposts and Retaliation Attackers.",
    },
    target,
  ),
  /Outposts/,
);
assert.equal(
  abilityRestriction(
    { ...restrictedAbility, ability_text: "Increases damage against non-Armada Hostiles." },
    target,
  ),
  null,
);
const restrictedWinner = { ...winner, below_deck_crew: "Planetfall Ortegas" };
const explanation = explainCombat(restrictedWinner, [restrictedAbility]);
assert.match(explanation.observations.join(" "), /not credited/);
const zero = explainCombat(
  { ...current, combat_rounds: JSON.stringify([{ ...rounds[0], polaronBlocked: 0 }]) },
  [],
);
assert.match(zero.observations.join(" "), /cannot be inferred as 0%/);
const matchedCatalog = [
  { ...catalog[0], officer_name: "Current Captain", ability_role: "captain", ability_id: 123 },
  { ...catalog[0], officer_name: "Current Captain", ability_role: "bridge", ability_id: 456 },
];
const matched = explainCombat(
  {
    ...current,
    ability_triggers: JSON.stringify([
      { officer: "Current Captain", abilityId: "123", count: 2, round: 1 },
    ]),
  },
  matchedCatalog,
);
assert.equal(matched.officerAbilities[0].activations, 2);
assert.equal(
  matched.officerAbilities[1].activations,
  0,
  "captain triggers must not be credited to a different bridge ability",
);
assert.ok(
  analyzeCombatCrews(
    { ...current, combat_rounds: JSON.stringify([{ ...rounds[0], polaronBlocked: 0 }]) },
    [...wins, ...trialWins].map((r) => ({
      ...r,
      combat_rounds: JSON.stringify([{ ...rounds[0], polaronBlocked: 0 }]),
    })),
    catalog,
    { name: "Vengeance", faction: 0, art: 47 },
  ).trial,
  "zero blocked field must not permanently veto a Polaron officer test",
);
assert.equal(
  analyzeCombatCrews(current, [{ ...winner, final_hhp: 0 }], catalog).best,
  null,
  "mutual destruction not success",
);
assert.equal(
  analyzeCombatCrews(current, [{ ...winner, target_start: 0.2 }], catalog).best,
  null,
  "partial target not a full kill",
);
assert.equal(
  analyzeCombatCrews(current, [{ ...winner, fleet_size: 2 }], catalog).best,
  null,
  "assisted battles separated",
);
assert.equal(
  analyzeCombatCrews(current, [{ ...winner, combat_rounds: "[]" }], catalog).best,
  null,
  "no invented round evidence",
);
assert.equal(
  analyzeCombatCrews(current, wins, catalog, { name: "Vengeance", art: 47, faction: 0 }).trial,
  null,
  "ability text alone is insufficient evidence",
);
assert.equal(explainCombat({ ...current, combat_rounds: "invalid" }, catalog).weakness, "unknown");
const splitRanks = analyzeCombatCrews(
  current,
  wins.map((r, i) => ({
    ...r,
    officer_context: JSON.stringify([{ name: "Winning Captain", rank: i, level: 10 }]),
  })),
  [],
);
assert.equal(
  splitRanks.coverage.crews,
  5,
  "officer ranks remain separate context groups, including current",
);

const db = new Database(":memory:");
db.exec(`
CREATE TABLE stfc_events(id INTEGER PRIMARY KEY,owner);
CREATE TABLE stfc_parsed_battle_targets(event_id,side,loca_id,hull_id,parsed_level,target_family,parsed_name);
CREATE TABLE stfc_parsed_battles(event_id,battle_id);
CREATE TABLE stfc_parsed_ships(event_id,ship_id INTEGER,player_id,side,ship_name,ship_level,hull_id,initial_hhp,final_hhp,max_hhp,max_shp);
CREATE TABLE stfc_parsed_officers(event_id,ship_id INTEGER,side,officer_name,is_captain,is_bridge,officer_rank,rank,officer_level,level);
CREATE TABLE stfc_attack_mitigation(event_id,round_num,attacker_ship_id,defender_ship_id,actual_damage_taken,overall_mitigation_pct);
CREATE TABLE stfc_parsed_events(event_id,round_num,subround_num,event_index,subject TEXT,object_id TEXT,verb,damage_to_shp,damage_to_hhp,damage_polaron,damage_polaron_mitigated,damage_infusion,value,crit,weapon_name,weapon_id,officer_name,ability_name,ability_id);
CREATE INDEX pe_event ON stfc_parsed_events(event_id,verb);
`);
for (let id = 1; id <= 5; id++) {
  db.prepare("INSERT INTO stfc_events VALUES(?,?)").run(id, id === 5 ? 2 : 1);
  db.prepare(
    "INSERT INTO stfc_parsed_battle_targets VALUES(?,'target',9,4,?,'hostile','Klingon Polaron Prototype')",
  ).run(id, id === 4 ? 70 : 71);
  db.prepare("INSERT INTO stfc_parsed_battles VALUES(?,?)").run(id, String(id));
  db.prepare(
    "INSERT INTO stfc_parsed_ships VALUES(?,10,?,'initiator','Vengeance',75,47,100,90,100,50)",
  ).run(id, id === 1 ? "a" : "b");
  db.prepare(
    "INSERT INTO stfc_parsed_ships VALUES(?,0,'hostile','target','Prototype',71,4,100,0,100,50)",
  ).run(id);
  for (const [name, captain] of [
    ["Captain", 1],
    ["Bridge A", 0],
    ["Bridge B", 0],
  ])
    db.prepare(
      "INSERT INTO stfc_parsed_officers VALUES(?,10,'initiator',?,?,1,3,NULL,10,NULL)",
    ).run(id, name, captain);
  db.prepare("INSERT INTO stfc_attack_mitigation VALUES(?,1,'10','0',100,.5)").run(id);
  for (const [index, verb, subject, object, officer] of [
    [4, "attack", "0", "10", null],
    [2, "ability", "10", null, "Captain"],
    [3, "attack", "10", "0", null],
  ]) {
    db.prepare(
      "INSERT INTO stfc_parsed_events VALUES(?,1,0,?,?,?,?,0,20,50,10,0,NULL,0,'Cannon','1',?,'Defense','7')",
    ).run(id, index, subject, object, verb, officer);
  }
}
db.exec("CREATE INDEX idx_stfc_crew_target ON stfc_parsed_battle_targets(loca_id,hull_id,parsed_level,side,event_id DESC)");
const sql = parsedCrewSql("AND e.owner=?", false, false, true, true);
assert.ok(db.prepare("EXPLAIN QUERY PLAN " + sql).all(1, 1, 1, 17).some(r=>r.detail.includes("SEARCH t USING COVERING INDEX idx_stfc_crew_target")));
const rows = db.prepare(sql).all(1, 1, 1, 17);
assert.deepEqual(
  rows.map((r) => r.event_id),
  [3, 2, 1],
  "all authorized exact-target players, no inaccessible uploads",
);
assert.deepEqual(
  JSON.parse(rows[0].firing_pattern).map((x) => x.index),
  [3, 4],
  "shots preserve firing order",
);
assert.equal(
  JSON.parse(rows[0].combat_rounds)[0].shieldRepair,
  null,
  "missing shield repairs not zero",
);
assert.equal(JSON.parse(rows[0].ability_triggers)[0].officer, "Captain");
assert.deepEqual(db.prepare(sql).all(5, 1, 1, 17), [], "selected event requires authorization");
db.close();
console.log(
  "Combat crews: ordered shots, rounds, triggers, access, full-target outcomes, dissimilar crews, rank contexts and supported trial passed",
);
