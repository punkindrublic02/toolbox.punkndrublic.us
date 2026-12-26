import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvFile(path.resolve(process.cwd(), ".env"));
loadEnvFile(path.resolve(process.cwd(), "local-sync", ".env"));

const dbPath = path.resolve(process.env.STFC_DB_PATH ?? "data/combatlogs.db");
const limitArg = process.argv.find((arg) => arg.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 0;
const batchArg = process.argv.find((arg) => arg.startsWith("--batch="));
const batchSize = Math.max(50, Math.min(batchArg ? Number(batchArg.slice("--batch=".length)) : 500, 5000));
const append = process.argv.includes("--append");

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("busy_timeout = 10000");

function parseJson(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function firstFinite(...values) {
  for (const value of values) {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return null;
}

function statKey(level, hullHp, shieldHp) {
  return `${level}|${hullHp}|${shieldHp}`;
}

function isHostileBattle(journal) {
  if (!journal) return false;
  const battleType = Number(journal.battle_type);
  if (battleType !== 2) return false;
  if (journal.armada_owner || journal.armada_id || journal.armada_reward) return false;
  return true;
}

function targetLevelFromJournal(journal, parsedLevel) {
  return firstFinite(
    parsedLevel,
    journal?.target_fleet_data?.ship_levels?.[0],
    journal?.target_fleet_data?.level,
    journal?.target_fleet_data?.ship_level,
  );
}

db.exec(`
  CREATE TABLE IF NOT EXISTS stfc_battle_hostile_matches (
    event_id INTEGER PRIMARY KEY,
    battle_id TEXT,
    battle_time TEXT,
    target_id TEXT,
    target_player_id TEXT,
    target_display_name TEXT,
    target_level INTEGER,
    target_hull_id INTEGER,
    target_hull_hp REAL,
    target_shield_hp REAL,
    loot_roll_key TEXT,
    raw_battle_type INTEGER,
    hostile_id TEXT,
    hostile_name TEXT,
    hostile_family TEXT,
    hostile_level INTEGER,
    hostile_ship_type TEXT,
    hostile_hull_type TEXT,
    hostile_strength REAL,
    hostile_warp INTEGER,
    systems_json TEXT,
    rewards_json TEXT,
    exact_hp_match INTEGER,
    hull_hp_delta REAL,
    shield_hp_delta REAL,
    match_method TEXT,
    matched_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_stfc_battle_hostile_matches_name
    ON stfc_battle_hostile_matches(hostile_family, target_level);
  CREATE INDEX IF NOT EXISTS idx_stfc_battle_hostile_matches_target
    ON stfc_battle_hostile_matches(target_player_id, target_level);
`);

const hostileRows = db.prepare(`
  SELECT
    CAST(e.id AS TEXT) AS hostile_id,
    COALESCE(e.name, l.text) AS hostile_name,
    lower(trim(COALESCE(e.name, l.text, 'unknown'))) AS hostile_family,
    CAST(json_extract(e.raw_json, '$.level') AS REAL) AS level,
    CAST(json_extract(e.raw_json, '$.stats.hull_hp') AS REAL) AS hull_hp,
    CAST(json_extract(e.raw_json, '$.stats.shield_hp') AS REAL) AS shield_hp,
    json_extract(e.raw_json, '$.ship_type_name') AS ship_type_name,
    json_extract(e.raw_json, '$.ship_type') AS ship_type,
    json_extract(e.raw_json, '$.hull_type_name') AS hull_type_name,
    json_extract(e.raw_json, '$.hull_type') AS hull_type,
    CAST(json_extract(e.raw_json, '$.strength') AS REAL) AS strength,
    CAST(json_extract(e.raw_json, '$.warp') AS REAL) AS warp,
    json_extract(e.raw_json, '$.systems') AS systems_json,
    json_extract(e.raw_json, '$.resources') AS rewards_json
  FROM entities e
  LEFT JOIN stfc_loca l
    ON l.loca_id = e.loca_id
   AND l.lang = 'en'
  WHERE e.type = 'hostile'
`).all();

const byStats = new Map();
for (const row of hostileRows) {
  const level = firstFinite(row.level);
  const hullHp = firstFinite(row.hull_hp);
  const shieldHp = firstFinite(row.shield_hp);
  if (!Number.isFinite(level) || !Number.isFinite(hullHp) || !Number.isFinite(shieldHp)) continue;

  const hostile = {
    hostile_id: row.hostile_id,
    hostile_name: row.hostile_name,
    hostile_family: row.hostile_family,
    hostile_level: level,
    hostile_ship_type: row.ship_type_name ?? row.ship_type ?? null,
    hostile_hull_type: row.hull_type_name ?? row.hull_type ?? null,
    hostile_strength: firstFinite(row.strength),
    hostile_warp: firstFinite(row.warp),
    systems_json: row.systems_json ?? "[]",
    rewards_json: row.rewards_json ?? "[]",
    hull_hp: hullHp,
    shield_hp: shieldHp,
  };

  const key = statKey(level, hullHp, shieldHp);
  const existing = byStats.get(key);
  if (!existing || hostile.systems_json === "[]") byStats.set(key, hostile);
}

const selectBattleBatch = db.prepare(`
  SELECT
    pb.event_id,
    pb.battle_id,
    pb.battle_time,
    pb.target_id,
    ps.player_id AS target_player_id,
    ps.display_name AS target_display_name,
    ps.ship_level AS parsed_target_level,
    ps.hull_id AS target_hull_id,
    ps.max_hhp AS target_hull_hp,
    ps.max_shp AS target_shield_hp,
    CAST(json_extract(e.raw_json, '$.journal.battle_type') AS REAL) AS raw_battle_type,
    json_extract(e.raw_json, '$.journal.armada_owner') AS armada_owner,
    json_extract(e.raw_json, '$.journal.armada_id') AS armada_id,
    json_extract(e.raw_json, '$.journal.armada_reward') AS armada_reward,
    CAST(json_extract(e.raw_json, '$.journal.target_fleet_data.level') AS REAL) AS journal_target_level,
    CAST(json_extract(e.raw_json, '$.journal.target_fleet_data.ship_level') AS REAL) AS journal_target_ship_level,
    CAST(json_extract(e.raw_json, '$.journal.target_fleet_data.ship_levels[0]') AS REAL) AS journal_target_ship_level_0,
    CAST(json_extract(e.raw_json, '$.journal.target_fleet_data.max_ship_hps[0]') AS REAL) AS journal_target_hull_hp,
    CAST(json_extract(e.raw_json, '$.journal.target_fleet_data.max_ship_shps[0]') AS REAL) AS journal_target_shield_hp,
    json_extract(e.raw_json, '$.journal.chest_drop.loot_roll_key') AS loot_roll_key
  FROM stfc_parsed_battles pb
  JOIN stfc_parsed_ships ps
    ON ps.event_id = pb.event_id
   AND ps.side = 'target'
  JOIN stfc_events e
    ON e.id = pb.event_id
  WHERE pb.event_id < ?
  ORDER BY pb.event_id DESC
  LIMIT ?
`);

const upsert = db.prepare(`
  INSERT INTO stfc_battle_hostile_matches (
    event_id, battle_id, battle_time, target_id, target_player_id, target_display_name,
    target_level, target_hull_id, target_hull_hp, target_shield_hp, loot_roll_key,
    raw_battle_type, hostile_id, hostile_name, hostile_family, hostile_level,
    hostile_ship_type, hostile_hull_type, hostile_strength, hostile_warp, systems_json,
    rewards_json, exact_hp_match, hull_hp_delta, shield_hp_delta, match_method, matched_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 'exact_level_hull_shield_hp', CURRENT_TIMESTAMP)
  ON CONFLICT(event_id) DO UPDATE SET
    battle_id = excluded.battle_id,
    battle_time = excluded.battle_time,
    target_id = excluded.target_id,
    target_player_id = excluded.target_player_id,
    target_display_name = excluded.target_display_name,
    target_level = excluded.target_level,
    target_hull_id = excluded.target_hull_id,
    target_hull_hp = excluded.target_hull_hp,
    target_shield_hp = excluded.target_shield_hp,
    loot_roll_key = excluded.loot_roll_key,
    raw_battle_type = excluded.raw_battle_type,
    hostile_id = excluded.hostile_id,
    hostile_name = excluded.hostile_name,
    hostile_family = excluded.hostile_family,
    hostile_level = excluded.hostile_level,
    hostile_ship_type = excluded.hostile_ship_type,
    hostile_hull_type = excluded.hostile_hull_type,
    hostile_strength = excluded.hostile_strength,
    hostile_warp = excluded.hostile_warp,
    systems_json = excluded.systems_json,
    rewards_json = excluded.rewards_json,
    exact_hp_match = excluded.exact_hp_match,
    hull_hp_delta = excluded.hull_hp_delta,
    shield_hp_delta = excluded.shield_hp_delta,
    match_method = excluded.match_method,
    matched_at = CURRENT_TIMESTAMP
`);

let scanned = 0;
let matched = 0;
let skipped = 0;

const writeMatches = db.transaction((rows) => {
  for (const row of rows) {
    scanned += 1;
    if (firstFinite(row.raw_battle_type) !== 2 || row.armada_owner || row.armada_id || row.armada_reward) {
      skipped += 1;
      continue;
    }

    const targetLevel = firstFinite(
      row.parsed_target_level,
      row.journal_target_ship_level_0,
      row.journal_target_level,
      row.journal_target_ship_level,
    );
    const targetHullHp = firstFinite(row.journal_target_hull_hp, row.target_hull_hp);
    const targetShieldHp = firstFinite(row.journal_target_shield_hp, row.target_shield_hp);
    if (!Number.isFinite(targetLevel) || !Number.isFinite(targetHullHp) || !Number.isFinite(targetShieldHp)) {
      skipped += 1;
      continue;
    }

    const hostile = byStats.get(statKey(targetLevel, targetHullHp, targetShieldHp));
    if (!hostile) {
      skipped += 1;
      continue;
    }

    upsert.run(
      row.event_id,
      row.battle_id,
      row.battle_time,
      row.target_id,
      row.target_player_id,
      row.target_display_name,
      targetLevel,
      row.target_hull_id,
      targetHullHp,
      targetShieldHp,
      row.loot_roll_key ?? null,
      firstFinite(row.raw_battle_type),
      hostile.hostile_id,
      hostile.hostile_name,
      hostile.hostile_family,
      hostile.hostile_level,
      hostile.hostile_ship_type,
      hostile.hostile_hull_type,
      hostile.hostile_strength,
      hostile.hostile_warp,
      hostile.systems_json,
      hostile.rewards_json,
    );
    matched += 1;
  }
});

if (!append) {
  db.prepare(`DELETE FROM stfc_battle_hostile_matches`).run();
}

let battleRows = 0;
let cursor = Number.MAX_SAFE_INTEGER;
let remaining = limit > 0 ? limit : Number.MAX_SAFE_INTEGER;

while (remaining > 0) {
  const take = Math.min(batchSize, remaining);
  const rows = selectBattleBatch.all(cursor, take);
  if (!rows.length) break;

  battleRows += rows.length;
  writeMatches(rows);
  cursor = Math.min(...rows.map((row) => Number(row.event_id)));
  remaining -= rows.length;

  if (battleRows % (batchSize * 10) === 0) {
    console.log(JSON.stringify({ scanned, matched, skipped, cursor }));
  }
}

const total = db.prepare(`SELECT COUNT(*) AS count FROM stfc_battle_hostile_matches`).get().count;
console.log(JSON.stringify({
  dbPath,
  mode: append ? "append" : "refresh",
  hostiles: hostileRows.length,
  batchSize,
  battleRows,
  scanned,
  matched,
  skipped,
  totalMatches: total,
}, null, 2));

db.close();
