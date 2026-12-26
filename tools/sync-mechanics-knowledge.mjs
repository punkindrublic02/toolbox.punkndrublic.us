import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const knowledgeDir = path.join(root, "game-knowledge");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([^=]+)=(.*)$/);
    if (!match) continue;
    const key = match[1].trim();
    const value = match[2].trim().replace(/^["']|["']$/g, "");
    process.env[key] = value;
  }
}

loadEnvFile(path.join(root, ".env"));
loadEnvFile(path.join(root, "local-sync", ".env"));

const dbPath = process.env.STFC_DB_PATH || "data/combatlogs.db";
const db = new Database(dbPath);

function readKnowledgeFiles() {
  if (!fs.existsSync(knowledgeDir)) return [];
  return fs.readdirSync(knowledgeDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const filePath = path.join(knowledgeDir, name);
      return { filePath, data: JSON.parse(fs.readFileSync(filePath, "utf8")) };
    });
}

function ensureTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stfc_mechanics_sources (
      source_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      url TEXT,
      publisher TEXT,
      source_type TEXT NOT NULL,
      notes TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_encounter_rules (
      rule_id TEXT PRIMARY KEY,
      encounter_type TEXT NOT NULL,
      applies_to TEXT,
      rule_kind TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 50,
      source_id TEXT,
      confidence REAL NOT NULL DEFAULT 1.0
    );

    CREATE TABLE IF NOT EXISTS stfc_recommended_crews (
      crew_id TEXT PRIMARY KEY,
      encounter_type TEXT NOT NULL,
      applies_to TEXT,
      ship_requirement TEXT,
      captain TEXT,
      officer_1 TEXT,
      officer_2 TEXT,
      below_deck TEXT,
      purpose TEXT,
      source_id TEXT,
      confidence REAL NOT NULL DEFAULT 1.0
    );

    CREATE TABLE IF NOT EXISTS stfc_stat_sources (
      stat_source_id TEXT PRIMARY KEY,
      stat_name TEXT NOT NULL,
      source_name TEXT NOT NULL,
      scope TEXT,
      applies_to TEXT,
      ships TEXT,
      rule_text TEXT NOT NULL,
      source_id TEXT,
      confidence REAL NOT NULL DEFAULT 1.0
    );

    CREATE TABLE IF NOT EXISTS stfc_expectation_profiles (
      profile_id TEXT PRIMARY KEY,
      encounter_type TEXT NOT NULL,
      applies_to TEXT,
      required_context TEXT,
      key_stats TEXT,
      useful_metrics TEXT,
      warning_signals TEXT,
      expectation_text TEXT NOT NULL,
      source_ids TEXT,
      confidence REAL NOT NULL DEFAULT 1.0
    );

    CREATE INDEX IF NOT EXISTS idx_stfc_expectation_profiles_type ON stfc_expectation_profiles(encounter_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_expectation_profiles_applies ON stfc_expectation_profiles(applies_to);
    CREATE INDEX IF NOT EXISTS idx_stfc_encounter_rules_type ON stfc_encounter_rules(encounter_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_encounter_rules_applies ON stfc_encounter_rules(applies_to);
    CREATE INDEX IF NOT EXISTS idx_stfc_recommended_crews_type ON stfc_recommended_crews(encounter_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_recommended_crews_applies ON stfc_recommended_crews(applies_to);
  `);
}

const upserts = {
  source: db.prepare(`
    INSERT INTO stfc_mechanics_sources (source_id, title, url, publisher, source_type, notes)
    VALUES (@source_id, @title, @url, @publisher, @source_type, @notes)
    ON CONFLICT(source_id) DO UPDATE SET
      title = excluded.title,
      url = excluded.url,
      publisher = excluded.publisher,
      source_type = excluded.source_type,
      notes = excluded.notes,
      updated_at = CURRENT_TIMESTAMP
  `),
  profile: db.prepare(`
    INSERT INTO stfc_expectation_profiles (
      profile_id, encounter_type, applies_to, required_context, key_stats,
      useful_metrics, warning_signals, expectation_text, source_ids, confidence
    ) VALUES (
      @profile_id, @encounter_type, @applies_to, @required_context, @key_stats,
      @useful_metrics, @warning_signals, @expectation_text, @source_ids, @confidence
    )
    ON CONFLICT(profile_id) DO UPDATE SET
      encounter_type = excluded.encounter_type,
      applies_to = excluded.applies_to,
      required_context = excluded.required_context,
      key_stats = excluded.key_stats,
      useful_metrics = excluded.useful_metrics,
      warning_signals = excluded.warning_signals,
      expectation_text = excluded.expectation_text,
      source_ids = excluded.source_ids,
      confidence = excluded.confidence
  `),
  rule: db.prepare(`
    INSERT INTO stfc_encounter_rules (rule_id, encounter_type, applies_to, rule_kind, rule_text, priority, source_id, confidence)
    VALUES (@rule_id, @encounter_type, @applies_to, @rule_kind, @rule_text, @priority, @source_id, @confidence)
    ON CONFLICT(rule_id) DO UPDATE SET
      encounter_type = excluded.encounter_type,
      applies_to = excluded.applies_to,
      rule_kind = excluded.rule_kind,
      rule_text = excluded.rule_text,
      priority = excluded.priority,
      source_id = excluded.source_id,
      confidence = excluded.confidence
  `),
  crew: db.prepare(`
    INSERT INTO stfc_recommended_crews (
      crew_id, encounter_type, applies_to, ship_requirement, captain, officer_1,
      officer_2, below_deck, purpose, source_id, confidence
    ) VALUES (
      @crew_id, @encounter_type, @applies_to, @ship_requirement, @captain, @officer_1,
      @officer_2, @below_deck, @purpose, @source_id, @confidence
    )
    ON CONFLICT(crew_id) DO UPDATE SET
      encounter_type = excluded.encounter_type,
      applies_to = excluded.applies_to,
      ship_requirement = excluded.ship_requirement,
      captain = excluded.captain,
      officer_1 = excluded.officer_1,
      officer_2 = excluded.officer_2,
      below_deck = excluded.below_deck,
      purpose = excluded.purpose,
      source_id = excluded.source_id,
      confidence = excluded.confidence
  `),
  stat: db.prepare(`
    INSERT INTO stfc_stat_sources (
      stat_source_id, stat_name, source_name, scope, applies_to, ships, rule_text, source_id, confidence
    ) VALUES (
      @stat_source_id, @stat_name, @source_name, @scope, @applies_to, @ships, @rule_text, @source_id, @confidence
    )
    ON CONFLICT(stat_source_id) DO UPDATE SET
      stat_name = excluded.stat_name,
      source_name = excluded.source_name,
      scope = excluded.scope,
      applies_to = excluded.applies_to,
      ships = excluded.ships,
      rule_text = excluded.rule_text,
      source_id = excluded.source_id,
      confidence = excluded.confidence
  `),
};

function withDefaults(row) {
  return { confidence: 1.0, priority: 50, ...row };
}

ensureTables();

const counts = { sources: 0, profiles: 0, rules: 0, recommended_crews: 0, stat_sources: 0 };
const tx = db.transaction((files) => {
  for (const { data } of files) {
    for (const row of data.sources ?? []) {
      upserts.source.run(withDefaults(row));
      counts.sources++;
    }
    for (const row of data.profiles ?? []) {
      upserts.profile.run(withDefaults(row));
      counts.profiles++;
    }
    for (const row of data.rules ?? []) {
      upserts.rule.run(withDefaults(row));
      counts.rules++;
    }
    for (const row of data.recommended_crews ?? []) {
      upserts.crew.run(withDefaults(row));
      counts.recommended_crews++;
    }
    for (const row of data.stat_sources ?? []) {
      upserts.stat.run(withDefaults(row));
      counts.stat_sources++;
    }
  }
});

const files = readKnowledgeFiles();
tx(files);
console.log(JSON.stringify({ dbPath, files: files.map((f) => path.basename(f.filePath)), counts }, null, 2));
