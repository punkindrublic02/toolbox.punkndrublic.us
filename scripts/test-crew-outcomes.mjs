import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { crewOutcome, findCrews, winningCrews, swaps } from "../local-sync/src/crewFinder.ts";
import { crewOutcomeColumns } from "../local-sync/src/crewOutcomeSql.ts";

const failed = {
  event_id: 1,
  player_id: "me",
  ship_name: "Vengeance",
  ship_level: 75,
  comparison_key: "prototype71",
  side: "initiator",
  battle_type: "parsed",
  opponent_ship_name: "Klingon Polaron Prototype",
  opponent_ship_level: 71,
  opponent_hull_id: 4,
  fleet_size: 1,
  target_start: 1,
  initial_hhp: 100,
  final_hhp: 0,
  target_final_hhp: 500,
  captain_name: "Picard",
  bridge_crew: "Picard | Scotty | Uhura",
  below_deck_crew: "Ilia",
  rounds: 4,
  cached: true,
  balance: 779.32e9,
  damage_dealt_per_round: 800e9,
  damage_dealt_actual: 3200e9,
  net_hull_damage_after_repairs: 100,
};
const losses = Array.from({ length: 6 }, (_, i) => ({
  ...failed,
  event_id: i + 2,
  bridge_crew: "Picard | Kirk | Uhura",
  balance: 681.22e9,
}));
const losing = findCrews(failed, losses);
assert.equal(losing.currentOutcome, "loss");
assert.equal(losing.options[0].losses, 1);
assert.equal(losing.options[1].losses, 6);
assert.ok(losing.options.every((o) => o.balanced === null && !o.recommendable));
assert.deepEqual(winningCrews(losing.options, "balanced"), []);
assert.deepEqual(swaps(losing.options, "balanced"), []);

const wins = Array.from({ length: 3 }, (_, i) => ({
  ...failed,
  event_id: i + 20,
  bridge_crew: "Picard | Kirk | Uhura",
  final_hhp: 75,
  target_final_hhp: 0,
  balance: 100,
  damage_dealt_per_round: 120,
  net_hull_damage_after_repairs: 25,
}));
const proven = findCrews(failed, wins);
assert.equal(
  winningCrews(proven.options, "balanced")[0].wins,
  3,
  "confirmed wins beat a much larger failed-attempt damage number",
);
const mixed = findCrews(failed, [
  ...wins,
  { ...wins[0], event_id: 30, final_hhp: 0, balance: 1e15 },
]);
assert.equal(
  mixed.options[1].balanced,
  100,
  "failed attempts must not inflate successful-run averages",
);
assert.equal(mixed.options[1].losses, 1);
assert.equal(
  mixed.options[1].recommendable,
  false,
  "a mixed-loss crew is not a repeatable farming recommendation",
);

for (const value of [null, undefined, "", " ", false, "bad"])
  assert.equal(crewOutcome({ ...wins[0], final_hhp: value }), "unknown");
assert.equal(crewOutcome({ ...wins[0], target_final_hhp: null, opponent_final_hhp: 0 }), "unknown");
assert.equal(crewOutcome({ ...wins[0], target_final_hhp: 1 }), "unfinished");
assert.equal(crewOutcome({ ...wins[0], fleet_size: 2 }), "assisted_win");
assert.equal(crewOutcome({ ...wins[0], fleet_size: null }), "unknown");
assert.equal(crewOutcome({ ...wins[0], final_hhp: 0, fleet_size: 2 }), "loss");
assert.equal(
  crewOutcome({ ...wins[0], final_hhp: 0, target_final_hhp: 0 }),
  "loss",
  "mutual destruction is not a surviving farming win",
);
assert.equal(findCrews(wins[0], []).options[0].recommendable, false, "one win is insufficient");
const partial=wins.map(row=>({...row,target_start:0.5}));
assert.equal(findCrews(partial[0],partial).options[0].recommendable,false,"partial-target wins do not prove full-target farming");
const unknownStart=wins.map(row=>({...row,target_start:null,opponent_initial_hhp:100,opponent_max_hhp:100}));
assert.equal(findCrews(unknownStart[0],unknownStart).targetState,'unknown');
assert.equal(findCrews(unknownStart[0],unknownStart).options[0].recommendable,false);

const db = new Database(":memory:");
try {
  db.exec(`CREATE TABLE stfc_parsed_ships(event_id INTEGER,side TEXT,final_hhp REAL,initial_hhp REAL,max_hhp REAL);
 CREATE INDEX ships_side ON stfc_parsed_ships(event_id,side);
 CREATE TABLE cached(event_id INTEGER,side TEXT,final_hhp REAL);
 INSERT INTO cached VALUES(1,'initiator',75),(2,'initiator',75),(3,'initiator',75),(4,'initiator',75),(5,'initiator',75),(6,'initiator',0),(7,'initiator',75);
 INSERT INTO stfc_parsed_ships(event_id,side,final_hhp) VALUES
 (1,'initiator',75),(1,'target',-10),(1,'target',5),
 (2,'initiator',75),(2,'target',NULL),(2,'target',0),
 (3,'initiator',75),(3,'target',0),(4,'initiator',75),
 (5,'initiator',75),(5,'initiator',50),(5,'target',0),
 (6,'initiator',0),(6,'target',0),(7,'initiator',75),(7,'target','unknown');`);
  const rows = db
    .prepare(`SELECT cb.*,${crewOutcomeColumns} FROM cached cb ORDER BY event_id`)
    .all();
  assert.equal(
    rows[0].target_final_hhp,
    5,
    "overkill on one opponent must not hide another surviving opponent",
  );
  assert.deepEqual(rows.map(crewOutcome), [
    "unfinished",
    "unknown",
    "win",
    "unknown",
    "assisted_win",
    "loss",
    "unknown",
  ]);
} finally {
  db.close();
}
console.log(
  "Crew outcomes: high-damage defeats, six failed comparisons, repeatable wins, mixed failures, unknown hulls, assisted/mutual kills and surviving target fleets passed",
);
