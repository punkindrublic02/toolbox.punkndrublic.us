// Run with: node --import tsx scripts/test-polaron-parser.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseBattleLog } = require("../src/combatlog/util/battleLog.ts");
const { attackDamage } = require("../src/combatlog/util/attackDamage.ts");
const { gatherStats } = require("../src/combatlog/util/combatLogStats.ts");
const { buildBattleLogText } = require("../src/combatlog/util/buildBattleLogText.ts");
const { buildStatsText } = require("../src/combatlog/util/export/buildStatsText.ts");
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/polaron-battle.json"), "utf8"));
const stronghold = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/polaron-stronghold-battle.json"), "utf8"));
const strongholdRounds = parseBattleLog(stronghold.battle_log);
assert.equal(strongholdRounds.length, 1);
assert.equal(strongholdRounds[0].hullMelts.length, 6);
const strongholdStats = gatherStats([], strongholdRounds, {});
const meltTotal = strongholdRounds[0].hullMelts.reduce((sum, x) => sum + x.damage_taken_hhp, 0);
assert.ok(Math.abs(meltTotal - 3039246294) < 1);
assert.equal(strongholdStats.ships[0].damageIn.length, 0);
assert.equal(strongholdStats.ships[0].hullMeltIn.length, 6);
const strongholdParsed = { battleLog: strongholdRounds, stats: strongholdStats, allShips: [], shipById: {} };
assert.equal(buildBattleLogText(strongholdParsed).split('\n').filter(line => line.includes('HULL MELT')).length, 6);
assert.match(buildStatsText(strongholdParsed), /Hull melt events\t6/);
const rounds = parseBattleLog(fixture.battle_log);
const events = rounds.flatMap((round) => round.subRounds.flatMap((sub) => sub.events));
const attacks = events.filter((event) => event.type === "attack");
assert.equal(rounds.length, 4);
assert.equal(attacks.length, 59);
assert.equal(events.filter((event) => event.type === "charge").length, 7);
assert.equal(attacks[0].damage_polaron, 131578142);
assert.equal(attacks[0].damage_polaron_mitigated, 11961637.310000002);
assert.equal(attacks[0].triggers.length, 2);
assert.equal(attacks[2].damage_infusion, 2652209944.084503);
assert.equal(attacks[3].damage_infusion_mitigated, -0.0011820793151855469);
assert.ok(attackDamage(attacks[0]).standard < 1);
for (const event of attacks) {
  const channels = attackDamage(event);
  assert.ok(Math.abs(channels.standard + channels.iso + channels.polaron + channels.infusion - channels.total) < 1,
    "Channel totals must reconcile with landed damage plus mitigation, within HP rounding");
}
const stats = gatherStats([], rounds, {});
const npc = stats.ships[0];
assert.ok(npc.damageOut.some((sample) => sample.polaron_damage > 0));
assert.ok(npc.damageIn.some((sample) => sample.infusion_damage > 0));
assert.ok(npc.damageOut.filter((sample) => sample.polaron_damage > 0).every((sample) => sample.std_damage < 1));
const parsed = { battleLog: rounds, stats, allShips: [], shipById: {} };
const tsv = buildBattleLogText(parsed);
const lines = tsv.split("\n").map((line) => line.split("\t"));
assert.ok(lines.every((line) => line.length === lines[0].length));
assert.equal(lines[0][18], "Polaron damage");
assert.equal(lines.find((line) => line[4] === "ATTACK")[18], (131578142).toLocaleString());
assert.match(buildStatsText(parsed), /Infusion damage mitigated/);
assert.match(buildStatsText(parsed), /Polaron damage/);

// Legacy records with no Apex or extensions, and records with two old extras.
const attack = [11, 2, 1, 0, 0, 0, 50, 950, 25, 975, 10, 15, 5];
const wrap = (payload) => [-96, -90, 1, -98, ...payload, -99, -89, -97];
for (const extension of [[], [0], [0, 0, 0]]) {
  const legacy = parseBattleLog(wrap([...attack, ...extension]))[0].subRounds[0].events[0];
  assert.equal(legacy.damage_polaron, undefined);
  assert.equal(legacy.damage_infusion, undefined);
  assert.equal(attackDamage(legacy).standard, 70);
}
// Future fields are retained; signed residuals do not eat following ability blocks.
const future = parseBattleLog(wrap([...attack, 0, 0, 0, 100, 10, 50, -0.001, 123]))[0].subRounds[0].events[0];
assert.equal(future.extra_values.at(-1), 123);
assert.equal(future.damage_polaron, 100);
assert.equal(future.damage_infusion_mitigated, -0.001);
// Large damage values may round to a signed integer rather than a fraction.
const large = parseBattleLog(wrap([...attack, 0, 0, 0, 100, 10, 50, -2]))[0].subRounds[0].events[0];
assert.equal(large.damage_infusion_mitigated, -2);
// Recorded level-70 marauder encounter, event 163198: eleven-digit Infusion
// and trillion-scale Isolytic damage must not become standard damage.
const recent = parseBattleLog(wrap([710567822, 0, 1, 0, 1, 1,
  186978559017, 294879049266, 268743576594, 900000000000000042,
  743453514976.2, 268743576594, 13168435253085.84, 0,
  0, 0, 0, 0, 186978559016.51428, 0.0042724609375]))[0].subRounds[0].events[0];
assert.equal(recent.damage_infusion, 186978559016.51428);
assert.ok(Math.abs(attackDamage(recent).standard - recent.damage_std_mitigated) < 1);
for (const name of ["example_raw_combat_log.json", "example_raw_combat_log2.json"]) {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "../combatlog-data", name), "utf8"));
  const journal = raw.journal ?? raw;
  assert.ok(parseBattleLog(journal.battle_log).length > 0, `Legacy fixture ${name}`);
}
console.log("Polaron/Infusion parser, statistics, exports, signed residuals, and legacy fixtures passed.");

const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { DamageGraph } = require("../src/combatlog/components/DamageGraph.tsx");
const { Stats } = require("../src/combatlog/components/Stats.tsx");
const { BattleLog } = require("../src/combatlog/components/BattleLog.tsx");
const ships = Object.keys(stats.ships).map((id) => ({
  shipId: Number(id), displayName: id === "0" ? "Prototype" : "Player",
  officers: [], infoId: id, infoIndex: 0,
  fleetInfo: { ship_hps: { [id]: 1 }, ship_levels: { [id]: 67 } },
  fleetData: {},
}));
const uiParsed = { ...parsed, allShips: ships, shipById: Object.fromEntries(ships.map((ship) => [ship.shipId, ship])) };
for (const Component of [DamageGraph, Stats, BattleLog]) {
  const html = renderToStaticMarkup(React.createElement(Component, {
    parsedData: uiParsed, input: {}, data: { officer: {}, ship: {}, hostile: {}, forbidden_tech: {}, translations: {} }, raw_json: false,
  }));
  assert.match(html, /Polaron/);
  assert.match(html, /Infusion/);
  if (Component === Stats) {
    assert.match(html, /Outgoing damage/);
    assert.match(html, /Incoming damage/);
    assert.doesNotMatch(html, /Infinity/);
  }
}
console.log("Damage graph and statistics rendering passed.");
const strongholdShips = Object.keys(strongholdStats.ships).map((id) => ({
  shipId: Number(id), displayName: id === '0' ? 'Stronghold' : `Participant ${id}`,
  side: id === '0' ? 'target' : 'initiator', officers: [], infoId: id, infoIndex: 0,
  fleetInfo: { ship_hps: { [id]: 1 }, ship_levels: { [id]: 70 } }, fleetData: {},
}));
const strongholdUi = { ...strongholdParsed, allShips: strongholdShips, shipById: Object.fromEntries(strongholdShips.map(ship => [ship.shipId, ship])) };
for (const Component of [BattleLog, Stats, DamageGraph]) {
  const html = renderToStaticMarkup(React.createElement(Component, {
    parsedData: strongholdUi, input: {}, data: { officer: {}, ship: {}, hostile: {}, forbidden_tech: {}, translations: {} }, raw_json: false,
  }));
  assert.match(html, /Hull [Mm]elt/);
  if (Component !== DamageGraph) assert.match(html, /3\.04B/);
}
console.log('Actual Polaron Stronghold hull-melt fixture rendered.');

// Exercise migrations and both event-storage paths in an isolated database.
process.env.DB_PATH = ":memory:";
const { db, initDb } = require("../local-sync/src/db.ts");
initDb();
const { populateParsedBreakouts } = require("../local-sync/src/parseAndStore.ts");
try {
  db.prepare("INSERT INTO stfc_events(id, type) VALUES (1, 'test')").run();
  db.prepare("INSERT INTO stfc_parsed_battles(event_id, initiator_wins, parsed_json) VALUES (1, 1, '{}')").run();
  populateParsedBreakouts(1, { journal: {} }, parsed);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stfc_attack_mitigation").get().n, 59);
  const row = db.prepare("SELECT * FROM stfc_attack_mitigation ORDER BY parsed_event_id LIMIT 1").get();
  assert.equal(row.polaron_damage_total, 131578142);
  assert.equal(row.polaron_damage_mitigated, 11961637.310000002);
  assert.ok(row.std_damage_total < 1);
  const outgoing = db.prepare("SELECT * FROM stfc_ship_battle_summary WHERE ship_id = '0'").get();
  assert.ok(outgoing.polaron_damage_dealt > 0);
  assert.ok(outgoing.infusion_damage_taken > 0);
  const signed = db.prepare("SELECT MIN(damage_infusion_mitigated) AS value FROM stfc_parsed_events").get();
  assert.ok(signed.value < 0, "Storage preserves client rounding residuals");
  // The object-based compatibility path must retain the channels as well.
  populateParsedBreakouts(1, { journal: { battleLog: rounds } });
  assert.equal(db.prepare("SELECT SUM(damage_polaron) AS value FROM stfc_parsed_events").get().value,
    attacks.reduce((sum, event) => sum + (event.damage_polaron ?? 0), 0));
  for (const data of [strongholdParsed, undefined]) {
    populateParsedBreakouts(1, { journal: { battleLog: strongholdRounds } }, data);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stfc_parsed_events WHERE verb='hull_melt'").get().n, 6);
    assert.ok(Math.abs(db.prepare("SELECT SUM(damage_to_hhp) AS amount FROM stfc_parsed_events WHERE verb='hull_melt'").get().amount - meltTotal) < 1);
    const target = db.prepare("SELECT * FROM stfc_ship_battle_summary WHERE ship_id='0'").get();
    assert.equal(target.attacks_taken, 0);
    assert.ok(Math.abs(target.hull_damage_taken - meltTotal) < 1);
  }
  console.log("SQLite migrations, both storage paths, and damage views passed.");
} finally {
  db.close();
}
