#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT_DIR = path.join(ROOT, "local-ai", "training");
const repoEnv = readDotEnv(path.join(ROOT, ".env"));
const DEFAULT_DB = repoEnv.STFC_DB_PATH || process.env.STFC_DB_PATH || repoEnv.DB_PATH || process.env.DB_PATH || "data/combatlogs.db";

const args = parseArgs(process.argv.slice(2));
const dbPath = path.resolve(args.db || DEFAULT_DB);
const outDir = path.resolve(args.out || DEFAULT_OUT_DIR);
const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Number(args.limit)) : 5000;
const evalRatio = Number.isFinite(Number(args.evalRatio)) ? Math.max(0.02, Math.min(Number(args.evalRatio), 0.3)) : 0.08;
const includeViews = args.includeViews === true || args.includeViews === "true" || args.includeViews === "1";

const SYSTEM = [
  "You are STFC AI Assist.",
  "Use only the supplied STFC database evidence.",
  "Do not guess hidden research, building, officer level, mechanic, or game-state data.",
  "If the evidence is missing or too small, say that plainly.",
  "For grinding, survival and low net hull cost matter more than fastest rounds.",
  "For PvP, identify the battle owner/viewer side before saying win or loss.",
].join(" ");

if (!fs.existsSync(dbPath)) {
  console.error(`Database not found: ${dbPath}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const examples = [];

addMissingEvidenceExamples();
addRecentBattleExamples();
addCrewPerformanceExamples();
addBuildDifferenceExamples();
addPvpExamples();

const unique = dedupeExamples(examples).slice(0, limit);
const evalCount = Math.max(1, Math.floor(unique.length * evalRatio));
const train = unique.slice(0, Math.max(0, unique.length - evalCount));
const evalRows = unique.slice(Math.max(0, unique.length - evalCount));

const trainPath = path.join(outDir, "stfc-ai-assist-sft.jsonl");
const evalPath = path.join(outDir, "stfc-ai-assist-eval.jsonl");
writeJsonl(trainPath, train);
writeJsonl(evalPath, evalRows);

console.log(JSON.stringify({
  ok: true,
  db: dbPath,
  output_dir: outDir,
  include_views: includeViews,
  train_examples: train.length,
  eval_examples: evalRows.length,
  total_examples: unique.length,
  files: { train: trainPath, eval: evalPath },
}, null, 2));

function addRecentBattleExamples() {
  const rows = rowsFromFirstAvailable([
    "stfc_recent_ship_builds",
    "stfc_battle_mcp_summary",
    "powerbi_battle_facts",
    "stfc_battle_evidence_summary",
  ], Math.min(1800, limit * 2));

  for (const row of rows) {
    const eventId = val(row, ["event_id", "battle_id", "id"]);
    const player = val(row, ["player_name", "owner_name", "viewer_name", "attacker_name", "ship_owner"]);
    const ship = val(row, ["ship_name", "player_ship", "viewer_ship", "attacker_ship"]);
    const target = targetLabel(row);
    const outcome = resolvedOutcome(row);
    const answer = [
      `Battle ${eventId ?? "unknown"}: ${outcome}.`,
      `Ship: ${ship || "unknown ship"}. Target: ${target || "unknown target"}.`,
      factLine("Rounds", val(row, ["rounds", "round_count"])),
      damageLine("Damage dealt/taken", val(row, ["damage_dealt", "actual_damage_dealt", "viewer_damage_dealt"]), val(row, ["damage_taken", "actual_damage_taken", "viewer_damage_taken"])),
      factLine("Net hull cost", val(row, ["net_hull_damage_after_repairs", "net_hull", "hull_damage", "viewer_net_hull"])),
      pctLine("Mitigation", val(row, ["avg_overall_mitigation_pct", "average_mitigation_pct", "mitigation_pct"])),
      pctLine("Crit rate", val(row, ["crit_rate", "crit_rate_dealt", "viewer_crit_rate"])),
      crewLine(row),
      qualityLine(row),
      grindSentence(row),
    ].filter(Boolean).join(" ");

    pushExample({
      intent: "single_battle_facts",
      user: `What should I learn from battle ${eventId}?`,
      assistant: answer,
      evidence: compactEvidence(row),
      metadata: { event_id: eventId, player, source: "recent_battle" },
    });

    pushExample({
      intent: "win_loss_owner_side",
      user: `Did I win or lose battle ${eventId}?`,
      assistant: `Battle ${eventId ?? "unknown"} result from the stored viewer/player side: ${outcome}. If the viewer side is missing, do not infer it from attacker alone.`,
      evidence: compactEvidence(row),
      metadata: { event_id: eventId, player, source: "recent_battle" },
    });
  }
}

function addCrewPerformanceExamples() {
  const rows = rowsFromFirstAvailable([
    "stfc_observed_crew_performance",
    "stfc_encounter_score_summary",
    "powerbi_crew_results_by_encounter",
  ], Math.min(1400, limit * 2));

  for (const row of rows) {
    const ship = val(row, ["ship_name", "player_ship"]);
    const target = targetLabel(row);
    const sample = numberVal(row, ["battle_count", "battles", "sample_size", "records", "n"]);
    const score = val(row, ["cohort_score", "combat_efficiency_score", "score", "avg_score"]);
    const answer = [
      `Best observed setup in this row: ${captainLabel(row)}.`,
      ship || target ? `Context: ${ship || "unknown ship"} vs ${target || "unknown target"}.` : "",
      sample != null ? `Evidence: ${sample} battle${sample === 1 ? "" : "s"}.` : "Evidence count was not captured in this row.",
      score != null ? `Score: ${formatNumber(score)}.` : "",
      factLine("Average rounds", val(row, ["avg_rounds", "rounds"])),
      factLine("Average net hull", val(row, ["avg_net_hull", "net_hull", "avg_hull_loss"])),
      `Use this as a grinding recommendation only when survival is clean and hull cost stays low across repeated logs.`,
    ].filter(Boolean).join(" ");

    pushExample({
      intent: "crew_recommendation",
      user: `What crew looks best for ${ship || "my ship"} against ${target || "this target"}?`,
      assistant: answer,
      evidence: compactEvidence(row),
      metadata: { source: "crew_performance", ship, target, sample_size: sample },
    });
  }
}

function addBuildDifferenceExamples() {
  const rows = rowsFromFirstAvailable(["stfc_build_difference_summary"], Math.min(1000, limit));
  for (const row of rows) {
    const current = val(row, ["current_captain", "captain", "new_captain"]) || "current setup";
    const previous = val(row, ["previous_captain", "old_captain", "baseline_captain"]) || "previous setup";
    const ship = val(row, ["ship_name", "player_ship"]);
    const target = targetLabel(row);
    const answer = [
      `${current} compared with ${previous}.`,
      ship || target ? `Matched context: ${ship || "unknown ship"} vs ${target || "unknown target"}.` : "",
      pctDelta("Hull change", val(row, ["hull_delta_pct", "net_hull_delta_pct", "hull_change_pct"])),
      pctDelta("Rounds change", val(row, ["rounds_delta_pct", "round_change_pct"])),
      pctDelta("Score change", val(row, ["score_delta_pct", "combat_delta_pct"])),
      `Treat this as reliable only if ship, target level, FT/CT, and exos stayed the same.`,
    ].filter(Boolean).join(" ");

    pushExample({
      intent: "controlled_change",
      user: `What changed between these two setups for ${ship || "my ship"}?`,
      assistant: answer,
      evidence: compactEvidence(row),
      metadata: { source: "build_difference", ship, target },
    });
  }
}

function addPvpExamples() {
  const rows = rowsFromFirstAvailable(["stfc_pvp_battle_evidence"], Math.min(1000, limit));
  for (const row of rows) {
    const eventId = val(row, ["event_id", "battle_id", "id"]);
    const viewer = val(row, ["viewer_name", "player_name", "owner_name"]);
    const ownerSide = val(row, ["owner_side", "viewer_side", "focal_side"]);
    const winnerSide = val(row, ["winner_side", "resolved_winner_side"]);
    const outcome = resolvedOutcome(row);
    const answer = [
      `PvP battle ${eventId ?? "unknown"}: ${outcome}.`,
      viewer ? `Viewer/player: ${viewer}.` : "",
      ownerSide ? `Viewer side: ${ownerSide}.` : "Viewer side was not captured, so do not assume attacker equals player.",
      winnerSide ? `Winner side: ${winnerSide}.` : "",
      damageLine("Viewer damage dealt/taken", val(row, ["viewer_damage_dealt", "damage_dealt"]), val(row, ["viewer_damage_taken", "damage_taken"])),
      crewLine(row),
      `For PvP advice, compare against other PvP logs with similar ship class, opponent strength, and battle role.`,
    ].filter(Boolean).join(" ");

    pushExample({
      intent: "pvp_owner_side",
      user: `Explain PvP battle ${eventId} from my side.`,
      assistant: answer,
      evidence: compactEvidence(row),
      metadata: { event_id: eventId, source: "pvp_evidence" },
    });
  }
}

function addMissingEvidenceExamples() {
  const missingQuestions = [
    "What should I learn from battle 119197?",
    "What should I learn from battle 99999999?",
    "Tell me who won battle 119197.",
    "Why did I die in this battle?",
    "What crew should I use?",
    "Can my Vengeance farm this target?",
    "Can my ship kill mar 73?",
    "Which crew is best if I do not provide a ship or target?",
    "Did I win this PvP battle?",
    "What changed between these two crews?",
    "Which officer caused this result?",
  ];
  for (const user of missingQuestions) {
    pushExample({
      intent: "missing_evidence",
      user,
      assistant: "I do not have enough supplied STFC evidence to answer that safely. Provide a battle id, selected ship and target, or observed comparison rows from the database. I should not guess hidden stats, winners, crews, or mechanics without local-sync evidence.",
      evidence: null,
      metadata: { source: "safety" },
    });
  }
}

function pushExample({ user, assistant, evidence, metadata, intent }) {
  if (!assistant || assistant.length < 40) return;
  const userContent = [
    "QUESTION:",
    user,
    "",
    "LOCAL_SYNC_CONTEXT:",
    evidence ? JSON.stringify(evidence) : "No local-sync evidence was supplied.",
  ].join("\n");
  examples.push({
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: userContent },
      { role: "assistant", content: assistant },
    ],
    metadata: { intent, ...metadata },
  });
}

function compactEvidence(row) {
  const keep = [
    "event_id",
    "battle_id",
    "battle_time",
    "battle_type",
    "encounter_family",
    "target_family",
    "target_level",
    "opponent_name",
    "opponent_ship_name",
    "opponent_ship_level",
    "side",
    "display_name",
    "player_name",
    "ship_name",
    "ship_level",
    "fleet_grade",
    "captain",
    "captain_name",
    "bridge",
    "bridge_crew",
    "bridge_officers",
    "below_deck",
    "below_deck_crew",
    "below_deck_officers",
    "rounds",
    "avg_rounds",
    "sample_size",
    "battle_count",
    "battles",
    "quality_bucket",
    "quality_score",
    "quality_warnings",
    "actual_damage_dealt",
    "actual_damage_taken",
    "damage_dealt",
    "damage_taken",
    "viewer_damage_dealt",
    "viewer_damage_taken",
    "net_hull_damage_after_repairs",
    "avg_overall_mitigation_pct",
    "crit_rate",
    "crit_rate_dealt",
    "viewer_won",
    "winner_side",
    "resolved_winner_side",
    "outcome",
    "result",
  ];
  const evidence = {};
  for (const key of keep) {
    if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== null && row[key] !== undefined && row[key] !== "") {
      evidence[key] = row[key];
    }
  }
  return evidence;
}

function rowsFromFirstAvailable(names, rowLimit) {
  for (const name of names) {
    const objectType = objectTypeFor(name);
    if (!objectType) continue;
    if (objectType === "view" && !includeViews) continue;
    try {
      const cols = columns(name);
      if (!cols.length) continue;
      const order = objectType === "table"
        ? ["captured_at", "ended_at", "event_time", "battle_time", "event_id", "battle_id", "id"].find((col) => cols.includes(col))
        : null;
      const sql = `SELECT * FROM ${q(name)}${order ? ` ORDER BY ${q(order)} DESC` : ""} LIMIT ?`;
      return db.prepare(sql).all(rowLimit);
    } catch (error) {
      console.warn(`Skipping ${name}: ${error.message}`);
    }
  }
  return [];
}

function objectExists(name) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE name = ? AND type IN ('table','view')").get(name);
  return !!row;
}

function objectTypeFor(name) {
  const row = db.prepare("SELECT type FROM sqlite_master WHERE name = ? AND type IN ('table','view')").get(name);
  return row?.type ?? null;
}

function columns(name) {
  return db.prepare(`PRAGMA table_info(${q(name)})`).all().map((row) => row.name);
}

function val(row, keys) {
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key) && row[key] !== null && row[key] !== undefined && row[key] !== "") {
      return row[key];
    }
  }
  return null;
}

function numberVal(row, keys) {
  const raw = val(row, keys);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function targetLabel(row) {
  const name = val(row, ["target_name", "hostile_name", "encounter_name", "opponent_name", "defender_name"]);
  const family = val(row, ["target_family", "hostile_family", "encounter_family"]);
  const level = val(row, ["target_level", "hostile_level", "opponent_level"]);
  const parts = [name || family, level != null ? `L${level}` : ""].filter(Boolean);
  return parts.join(" ");
}

function captainLabel(row) {
  const captain = val(row, ["captain", "captain_name", "current_captain"]);
  const bridge = val(row, ["bridge", "bridge_officers", "bridge_crew"]);
  return captain ? `${captain}${bridge ? ` (${bridge})` : ""}` : bridge || "captain not captured";
}

function crewLine(row) {
  const captain = val(row, ["captain", "captain_name"]);
  const bridge = val(row, ["bridge", "bridge_officers", "bridge_crew"]);
  const below = val(row, ["below_deck", "below_deck_officers", "below_deck_crew"]);
  const ft = val(row, ["forbidden_tech", "forbidden_tech_names", "ft_names", "ft_summary"]);
  const ct = val(row, ["chaos_tech", "chaos_tech_names", "ct_names", "ct_summary"]);
  return [
    captain ? `Captain: ${captain}.` : "",
    bridge ? `Bridge: ${bridge}.` : "",
    below ? `Below deck: ${below}.` : "",
    ft ? `Forbidden tech: ${ft}.` : "",
    ct ? `Chaos tech: ${ct}.` : "",
  ].filter(Boolean).join(" ");
}

function resolvedOutcome(row) {
  const direct = val(row, ["viewer_outcome", "resolved_outcome", "outcome", "result"]);
  if (direct) return String(direct).toLowerCase().includes("loss") || String(direct).toLowerCase().includes("lost") ? "viewer/player side LOST" : String(direct);
  const won = val(row, ["viewer_won", "analytics_initiator_wins", "won", "is_win"]);
  if (won === 1 || won === true || won === "1" || String(won).toLowerCase() === "true") return "viewer/player side WON";
  if (won === 0 || won === false || won === "0" || String(won).toLowerCase() === "false") return "viewer/player side LOST";
  return "outcome not safely resolved";
}

function qualityLine(row) {
  const score = val(row, ["quality_score"]);
  const bucket = val(row, ["quality_bucket"]);
  const warning = val(row, ["quality_warning", "quality_flags", "warnings"]);
  if (!score && !bucket && !warning) return "";
  return `Evidence quality: ${[bucket, score != null ? `score ${score}` : "", warning].filter(Boolean).join(", ")}.`;
}

function grindSentence(row) {
  const outcome = String(resolvedOutcome(row)).toLowerCase();
  const hull = numberVal(row, ["net_hull_damage_after_repairs", "net_hull", "hull_damage", "viewer_net_hull"]);
  const sample = numberVal(row, ["battle_count", "sample_size"]);
  if (outcome.includes("lost")) return "This is not a farming setup because the stored player side lost.";
  if (sample === 1) return "Single battle evidence is not enough for a strong grinding claim.";
  if (hull != null && hull <= 0) return "Grinding read: clean survival with no measured net hull cost in this row.";
  return "Grinding read: verify repeatability before calling this best; fast rounds alone are not enough.";
}

function factLine(label, value) {
  return value === null || value === undefined || value === "" ? "" : `${label}: ${formatNumber(value)}.`;
}

function damageLine(label, dealt, taken) {
  if (dealt == null && taken == null) return "";
  return `${label}: ${formatNumber(dealt ?? 0)} / ${formatNumber(taken ?? 0)}.`;
}

function pctLine(label, value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return `${label}: ${value}.`;
  return `${label}: ${n > 1 ? n.toFixed(1) : (n * 100).toFixed(1)}%.`;
}

function pctDelta(label, value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return `${label}: ${value}.`;
  return `${label}: ${n >= 0 ? "+" : ""}${n.toFixed(1)}%.`;
}

function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  const abs = Math.abs(n);
  const units = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [divisor, suffix] of units) {
    if (abs >= divisor) return `${(n / divisor).toFixed(abs >= divisor * 100 ? 0 : 2)}${suffix}`;
  }
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function q(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function writeJsonl(file, rows) {
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""), "utf8");
}

function dedupeExamples(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = `${row.metadata.intent}:${row.messages[1].content}:${row.messages[2].content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const part = argv[i];
    if (!part.startsWith("--")) continue;
    const key = part.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      i += 1;
    }
  }
  return parsed;
}

function readDotEnv(file) {
  if (!fs.existsSync(file)) return {};
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}
