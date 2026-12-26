import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import "./env.ts";
import { scopeAnalyticsToEvents } from "../../mcp-server/src/analyticsScope";
import { installDerivedInvalidation } from "./derivedRefresh";

export const DB_PATH =
    process.env.DB_PATH ;
const PARSE_VERSION = "ts-parser-v11-polaron-infusion";

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
console.log(`[db] Using SQLite database: ${DB_PATH}`);

db.pragma("busy_timeout = 10000");
const journalMode = process.env.STFC_SQLITE_JOURNAL_MODE ?? "WAL";
try {
    db.pragma(`journal_mode = ${journalMode}`);
} catch (error) {
    console.warn(`Could not set SQLite journal_mode=${journalMode}; continuing with current database mode.`, error);
}
db.pragma("foreign_keys = ON");
db.pragma("synchronous = NORMAL");
const cacheKb = Math.max(16000, Number(process.env.STFC_SQLITE_CACHE_KB ?? 131072));
const mmapBytes = Math.max(0, Number(process.env.STFC_SQLITE_MMAP_BYTES ?? 268435456));
db.pragma(`cache_size = -${cacheKb}`);
db.pragma(`mmap_size = ${mmapBytes}`);
db.pragma("temp_store = MEMORY");

function ensureColumn(table: string, column: string, definition: string) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as any[];
    if (!columns.some((row) => row.name === column)) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
    }
}

function objectExists(name: string, type: "table" | "view" = "table") {
    const row = db.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = ? AND name = ?
    `).get(type, name);
    return !!row;
}

function tableRowCount(name: string) {
    if (!objectExists(name, "table")) return { count: 0 };
    const row = db.prepare(`SELECT COUNT(1) AS count FROM ${JSON.stringify(name)}`).get() as { count: number } | undefined;
    return row ?? { count: 0 };
}

function cleanupUnusedTables() {
    const emptyOnlyTables = [
        "entity_slots",
        "fleet_presets",
        "fleet_preset_setups",
        "network_packets_raw",
        "officer_presets",
        "quick_scan_raw",
        "sqlean_define",
    ];

    for (const table of emptyOnlyTables) {
        if (objectExists(table, "table") && tableRowCount(table).count === 0) {
            db.prepare(`DROP TABLE ${JSON.stringify(table)}`).run();
        }
    }

    const legacyDerivedTables = [
        "parser_metadata",
        "stfc_scans",
        "stfc_test_runs",
    ];

    for (const table of legacyDerivedTables) {
        if (objectExists(table, "table")) {
            db.prepare(`DROP TABLE ${JSON.stringify(table)}`).run();
        }
    }
}

function repairTerritoryReminderApiClientForeignKey() {
    if (!objectExists("stfc_territory_reminders", "table")) return;

    const foreignKeys = db.prepare("PRAGMA foreign_key_list(stfc_territory_reminders)").all() as any[];
    if (!foreignKeys.some((row) => row.table === "old_api_clients")) return;

    console.warn("Repairing stfc_territory_reminders foreign key from old_api_clients to api_clients.");

    db.pragma("foreign_keys = OFF");
    try {
        db.exec(`
          BEGIN IMMEDIATE;

          DROP TABLE IF EXISTS stfc_territory_reminders_fk_repair;
          CREATE TABLE stfc_territory_reminders_fk_repair (
            reminder_id INTEGER PRIMARY KEY AUTOINCREMENT,
            api_client_id INTEGER,
            alliance_id TEXT,
            created_by TEXT,
            zone_number INTEGER NOT NULL,
            system_name TEXT NOT NULL,
            system_id TEXT,
            territory_name TEXT,
            territory_type TEXT,
            starts_at TEXT NOT NULL,
            local_time_label TEXT,
            reminder_offsets_json TEXT NOT NULL,
            note TEXT,
            discord_channel_label TEXT,
            status TEXT NOT NULL DEFAULT 'scheduled',
            posted_discord_at TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
          );

          INSERT INTO stfc_territory_reminders_fk_repair (
            reminder_id,
            api_client_id,
            alliance_id,
            created_by,
            zone_number,
            system_name,
            system_id,
            territory_name,
            territory_type,
            starts_at,
            local_time_label,
            reminder_offsets_json,
            note,
            discord_channel_label,
            status,
            posted_discord_at,
            last_error,
            created_at,
            updated_at
          )
          SELECT
            reminder_id,
            CASE
              WHEN api_client_id IS NULL THEN NULL
              WHEN EXISTS (SELECT 1 FROM api_clients c WHERE c.id = stfc_territory_reminders.api_client_id) THEN api_client_id
              ELSE NULL
            END,
            alliance_id,
            created_by,
            zone_number,
            system_name,
            system_id,
            territory_name,
            territory_type,
            starts_at,
            local_time_label,
            reminder_offsets_json,
            note,
            discord_channel_label,
            status,
            posted_discord_at,
            last_error,
            created_at,
            updated_at
          FROM stfc_territory_reminders;

          DROP TABLE stfc_territory_reminders;
          ALTER TABLE stfc_territory_reminders_fk_repair RENAME TO stfc_territory_reminders;

          COMMIT;
        `);
    } catch (error) {
        try {
            db.exec("ROLLBACK;");
        } catch {
            // Keep the original migration failure visible.
        }
        throw error;
    } finally {
        db.pragma("foreign_keys = ON");
    }
}

function repairAiRequestLogApiClientForeignKey() {
    if (!objectExists("ai_request_log", "table")) return;

    const foreignKeys = db.prepare("PRAGMA foreign_key_list(ai_request_log)").all() as any[];
    if (!foreignKeys.some((row) => row.table === "old_api_clients")) return;

    console.warn("Repairing ai_request_log foreign key from old_api_clients to api_clients.");

    db.pragma("foreign_keys = OFF");
    try {
        db.exec(`
          BEGIN IMMEDIATE;

          DROP TABLE IF EXISTS ai_request_log_fk_repair;
          CREATE TABLE ai_request_log_fk_repair (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            api_client_id INTEGER,
            feature TEXT NOT NULL,
            request_hash TEXT,
            prompt_chars INTEGER NOT NULL DEFAULT 0,
            response_chars INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
          );

          INSERT INTO ai_request_log_fk_repair (
            id,
            api_client_id,
            feature,
            request_hash,
            prompt_chars,
            response_chars,
            status,
            created_at
          )
          SELECT
            id,
            CASE
              WHEN api_client_id IS NULL THEN NULL
              WHEN EXISTS (SELECT 1 FROM api_clients c WHERE c.id = ai_request_log.api_client_id) THEN api_client_id
              ELSE NULL
            END,
            feature,
            request_hash,
            prompt_chars,
            response_chars,
            status,
            created_at
          FROM ai_request_log;

          DROP TABLE ai_request_log;
          ALTER TABLE ai_request_log_fk_repair RENAME TO ai_request_log;

          COMMIT;
        `);
    } catch (error) {
        try {
            db.exec("ROLLBACK;");
        } catch {
            // Keep the original migration failure visible.
        }
        throw error;
    } finally {
        db.pragma("foreign_keys = ON");
    }
}

export function initDb() {
    // 1. Main Battle Store
    // event_id links back to stfc_events.id
    db.exec(`
    CREATE TABLE IF NOT EXISTS stfc_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT,
      timestamp TEXT,
      battle_id TEXT,
      attacker TEXT,
      defender TEXT,
      offense_rating REAL,
      defense_rating REAL,
      health_rating REAL,
      warp_speed REAL,
      is_mining INTEGER,
      is_cloaked INTEGER,
      is_debuffed INTEGER,
      is_supported INTEGER,
      coords_x INTEGER,
      coords_y INTEGER,
      crew_json TEXT,
      rounds_json TEXT,
      raw_json TEXT,
      ai_inferred_at TEXT,
      source TEXT,
      uploader_api_client_id INTEGER,
      uploader_player_id TEXT,
      uploader_alliance_id TEXT,
      client_version TEXT
    );

    CREATE TABLE IF NOT EXISTS stfc_parsed_battles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER UNIQUE, -- THIS MUST BE UNIQUE FOR THE FK TO WORK
      battle_id TEXT, 
      battle_time TEXT,
      initiator_id TEXT,
      target_id TEXT,
      initiator_wins INTEGER NOT NULL,
      parsed_json TEXT NOT NULL,
      raw_json TEXT,
      parse_error TEXT,
      parsed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      parse_version TEXT NOT NULL DEFAULT '${PARSE_VERSION}',
      summary_text TEXT,
      export_text TEXT,
      sections_json TEXT,
      analysis_json TEXT,
      battle_log_len TEXT,
      rounds TEXT,
      sub_rounds TEXT,
      attacks TEXT
    );

    CREATE TABLE IF NOT EXISTS stfc_parsed_ships (
      ship_entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL, -- Changed from 'id' to 'event_id' to match your parser logic
      ship_id INTEGER,
      player_id TEXT,
      side TEXT,
      ship_index INTEGER,
      display_name TEXT,
      ship_name TEXT,
      ship_level INTEGER,
      hull_id INTEGER,
      initial_hhp INTEGER,
      final_hhp INTEGER,
      max_hhp INTEGER,
      initial_shp INTEGER,
      final_shp INTEGER,
      max_shp INTEGER,
      officers_json TEXT,
      FOREIGN KEY (event_id) REFERENCES stfc_parsed_battles(event_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_parsed_battle_targets (
      target_entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      side TEXT NOT NULL,
      ship_index INTEGER NOT NULL DEFAULT 1,
      ship_id TEXT,
      fleet_id TEXT,
      player_id TEXT,
      display_name TEXT,
      parsed_name TEXT,
      parsed_name_with_level TEXT,
      parsed_level INTEGER,
      hull_id INTEGER,
      loca_id INTEGER,
      target_family TEXT,
      source TEXT NOT NULL DEFAULT 'frontend_parser',
      raw_json TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(event_id, side, ship_index),
      FOREIGN KEY (event_id) REFERENCES stfc_parsed_battles(event_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_parsed_officers (
      officer_entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL, -- Changed from 'id' to 'event_id'
      ship_id INTEGER,
      player_id TEXT,
      side TEXT,
      fleet_key TEXT,
      officer_id INTEGER,
      officer_name TEXT,
      officer_rank INTEGER,
      officer_level INTEGER,
      level INTEGER,
      rank INTEGER,
      slot_index INTEGER,
      is_captain INTEGER,
      is_bridge INTEGER,
      FOREIGN KEY (event_id) REFERENCES stfc_parsed_battles(event_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_parsed_events (
      parsed_event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      round_num INTEGER,
      subround_num INTEGER,
      event_index INTEGER,
      subject TEXT,
      verb TEXT,
      object_id TEXT,
      weapon_id TEXT,
      value REAL,
      damage_std REAL,
      damage_std_mitigated REAL,
      damage_iso REAL,
      damage_iso_mitigated REAL,
      damage_apex_mitigated REAL,
      damage_to_shp REAL,
      damage_to_hhp REAL,
      crit INTEGER,
      FOREIGN KEY (event_id) REFERENCES stfc_parsed_battles(event_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_hostile_rep_gains (
      rep_gain_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      battle_id TEXT,
      battle_time TEXT,
      player_id TEXT,
      player_name TEXT,
      target_id TEXT,
      target_name TEXT,
      target_level INTEGER,
      target_family TEXT,
      hostile_key TEXT,
      battle_type INTEGER,
      resource_id INTEGER NOT NULL,
      resource_name TEXT,
      faction_name TEXT,
      amount REAL NOT NULL,
      direction TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'resources_dropped',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(event_id, resource_id, source),
      FOREIGN KEY (event_id) REFERENCES stfc_events(id) ON DELETE CASCADE
    );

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
      hostile_warp REAL,
      systems_json TEXT,
      rewards_json TEXT,
      exact_hp_match INTEGER,
      hull_hp_delta REAL,
      shield_hp_delta REAL,
      match_method TEXT,
      matched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (event_id) REFERENCES stfc_events(id) ON DELETE CASCADE
    );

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
      confidence REAL NOT NULL DEFAULT 1.0,
      FOREIGN KEY (source_id) REFERENCES stfc_mechanics_sources(source_id)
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
      confidence REAL NOT NULL DEFAULT 1.0,
      FOREIGN KEY (source_id) REFERENCES stfc_mechanics_sources(source_id)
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
      confidence REAL NOT NULL DEFAULT 1.0,
      FOREIGN KEY (source_id) REFERENCES stfc_mechanics_sources(source_id)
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

    CREATE TABLE IF NOT EXISTS stfc_mechanics_aliases (
      alias TEXT PRIMARY KEY,
      canonical_type TEXT NOT NULL,
      canonical_id TEXT,
      canonical_name TEXT NOT NULL,
      notes TEXT,
      source_id TEXT,
      confidence REAL NOT NULL DEFAULT 0.8,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (source_id) REFERENCES stfc_mechanics_sources(source_id)
    );

    CREATE TABLE IF NOT EXISTS api_clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_key TEXT NOT NULL UNIQUE,
      display_name TEXT,
      player_id TEXT,
      alliance_id TEXT,
      can_read_mcp INTEGER NOT NULL DEFAULT 1,
      can_write_mcp INTEGER NOT NULL DEFAULT 0,
      battlelogs_shared INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ai_request_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_client_id INTEGER,
      feature TEXT NOT NULL,
      request_hash TEXT,
      prompt_chars INTEGER NOT NULL DEFAULT 0,
      response_chars INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
    );

    CREATE TABLE IF NOT EXISTS stfc_feedback (
      feedback_id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_client_id INTEGER,
      player_name TEXT,
      alliance_id TEXT,
      page_path TEXT,
      page_title TEXT,
      url TEXT,
      category TEXT NOT NULL DEFAULT 'general',
      severity TEXT NOT NULL DEFAULT 'normal',
      subject TEXT,
      message TEXT NOT NULL,
      context_json TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      admin_notes TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT,
      FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
    );

    CREATE TABLE IF NOT EXISTS stfc_player_profile_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      api_client_id INTEGER,
      player_id TEXT,
      player_name TEXT,
      alliance_id TEXT,
      ops_level INTEGER,
      player_level INTEGER,
      power REAL,
      faction_json TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      confidence REAL NOT NULL DEFAULT 0.5,
      raw_json TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
    );

    CREATE TABLE IF NOT EXISTS stfc_player_ship_snapshots (
      snapshot_id TEXT NOT NULL,
      ship_key TEXT NOT NULL,
      player_id TEXT,
      player_name TEXT,
      hull_id TEXT,
      ship_name TEXT,
      ship_level INTEGER,
      tier INTEGER,
      strength REAL,
      dock_slot INTEGER,
      is_active INTEGER,
      components_json TEXT,
      refits_json TEXT,
      forbidden_tech_json TEXT,
      chaos_tech_json TEXT,
      projectile_json TEXT,
      artifacts_json TEXT,
      research_modifiers_json TEXT,
      raw_json TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (snapshot_id, ship_key),
      FOREIGN KEY (snapshot_id) REFERENCES stfc_player_profile_snapshots(snapshot_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_player_officer_snapshots (
      snapshot_id TEXT NOT NULL,
      officer_id INTEGER,
      officer_name TEXT NOT NULL,
      player_id TEXT,
      player_name TEXT,
      officer_level INTEGER,
      officer_rank INTEGER,
      shards INTEGER,
      is_unlocked INTEGER,
      raw_json TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (snapshot_id, officer_name),
      FOREIGN KEY (snapshot_id) REFERENCES stfc_player_profile_snapshots(snapshot_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_player_research_snapshots (
      snapshot_id TEXT NOT NULL,
      research_id TEXT,
      research_name TEXT NOT NULL,
      category TEXT,
      research_level INTEGER,
      value REAL,
      applies_to TEXT,
      raw_json TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (snapshot_id, research_name),
      FOREIGN KEY (snapshot_id) REFERENCES stfc_player_profile_snapshots(snapshot_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_player_building_snapshots (
      snapshot_id TEXT NOT NULL,
      building_id TEXT,
      building_name TEXT NOT NULL,
      building_level INTEGER,
      station_area TEXT,
      value REAL,
      raw_json TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (snapshot_id, building_name),
      FOREIGN KEY (snapshot_id) REFERENCES stfc_player_profile_snapshots(snapshot_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_player_modifier_snapshots (
      snapshot_id TEXT NOT NULL,
      modifier_key TEXT NOT NULL,
      modifier_id TEXT,
      modifier_name TEXT NOT NULL,
      modifier_type TEXT,
      source_type TEXT,
      source_name TEXT,
      applies_to TEXT,
      value REAL,
      value_type TEXT,
      raw_json TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (snapshot_id, modifier_key),
      FOREIGN KEY (snapshot_id) REFERENCES stfc_player_profile_snapshots(snapshot_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_battle_build_context (
      event_id INTEGER NOT NULL,
      ship_id TEXT NOT NULL,
      side TEXT,
      snapshot_id TEXT,
      profile_snapshot_age_days REAL,
      context_source TEXT NOT NULL DEFAULT 'battle_log',
      confidence REAL NOT NULL DEFAULT 0.3,
      notes TEXT,
      linked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (event_id, ship_id, side),
      FOREIGN KEY (event_id) REFERENCES stfc_events(id) ON DELETE CASCADE,
      FOREIGN KEY (snapshot_id) REFERENCES stfc_player_profile_snapshots(snapshot_id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS parser_state (
      last_pk_id INTEGER DEFAULT 0,
      parser_status TEXT DEFAULT 'idle',
      last_heartbeat TEXT,
      last_error TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_battle_quick_facts (
      event_id INTEGER PRIMARY KEY,
      battle_time TEXT,
      initiator_name TEXT,
      target_name TEXT,
      initiator_wins INTEGER,
      rounds INTEGER,
      attacks INTEGER,
      total_damage REAL,
      hull_damage REAL,
      shield_damage REAL,
      total_repair REAL,
      crit_rate REAL,
      top_damage_dealer TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_battle_tags (
      event_id INTEGER NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (event_id, tag)
    );

    CREATE TABLE IF NOT EXISTS stfc_recent_ship_builds (
      cache_key TEXT PRIMARY KEY,
      event_id INTEGER NOT NULL,
      battle_id TEXT,
      battle_time TEXT,
      ship_id INTEGER,
      side TEXT,
      display_name TEXT,
      player_id TEXT,
      player_name TEXT,
      ship_name TEXT,
      ship_level INTEGER,
      hull_id INTEGER,
      fleet_grade INTEGER,
      offense_rating REAL,
      defense_rating REAL,
      health_rating REAL,
      officer_rating REAL,
      deflector_rating REAL,
      forbidden_tech_rating REAL,
      battle_type TEXT,
      encounter_family TEXT,
      target_family TEXT,
      solo_or_group TEXT,
      opponent_name TEXT,
      opponent_ship_name TEXT,
      opponent_ship_level INTEGER,
      captain_name TEXT,
      bridge_crew TEXT,
      below_deck_crew TEXT,
      rounds INTEGER,
      attacks_dealt INTEGER,
      attacks_taken INTEGER,
      damage_dealt_per_round REAL,
      damage_taken_per_round REAL,
      damage_exchange_ratio REAL,
      avg_overall_mitigation_pct REAL,
      crit_rate_dealt REAL,
      hull_repair_per_round REAL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_battle_active_modifiers (
      modifier_key TEXT PRIMARY KEY,
      event_id INTEGER NOT NULL,
      battle_id TEXT,
      battle_time TEXT,
      ship_id TEXT,
      side TEXT,
      display_name TEXT,
      player_id TEXT,
      player_name TEXT,
      ship_name TEXT,
      buff_id INTEGER,
      activator_id INTEGER,
      rank INTEGER,
      activation_time TEXT,
      expiry_time TEXT,
      is_timed INTEGER NOT NULL DEFAULT 0,
      raw_json TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_group_armada_participants (
      participant_key TEXT PRIMARY KEY,
      event_id INTEGER NOT NULL,
      battle_id TEXT,
      battle_time TEXT,
      armada_target_name TEXT,
      armada_target_family TEXT,
      armada_target_level INTEGER,
      ship_id TEXT,
      side TEXT,
      display_name TEXT,
      player_id TEXT,
      player_name TEXT,
      ship_name TEXT,
      ship_level INTEGER,
      hull_id INTEGER,
      fleet_grade INTEGER,
      captain_name TEXT,
      bridge_crew TEXT,
      below_deck_crew TEXT,
      rounds INTEGER,
      attacks_dealt INTEGER,
      attacks_taken INTEGER,
      damage_dealt_actual REAL,
      damage_taken_actual REAL,
      shield_damage_dealt REAL,
      hull_damage_dealt REAL,
      shield_damage_taken REAL,
      hull_damage_taken REAL,
      damage_dealt_per_round REAL,
      damage_taken_per_round REAL,
      damage_exchange_ratio REAL,
      avg_overall_mitigation_pct REAL,
      crit_rate_dealt REAL,
      crit_rate_taken REAL,
      hull_repaired REAL,
      hull_repair_per_round REAL,
      net_hull_damage_after_repairs REAL,
      team_damage_dealt_actual REAL,
      team_damage_taken_actual REAL,
      team_hull_repaired REAL,
      damage_share REAL,
      participant_rank_by_damage INTEGER,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (event_id) REFERENCES stfc_events(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_group_armada_summary (
      event_id INTEGER PRIMARY KEY,
      battle_id TEXT,
      battle_time TEXT,
      armada_target_name TEXT,
      armada_target_family TEXT,
      armada_target_level INTEGER,
      rounds INTEGER,
      participant_count INTEGER,
      player_count INTEGER,
      ship_count INTEGER,
      team_damage_dealt_actual REAL,
      team_damage_taken_actual REAL,
      team_shield_damage_dealt REAL,
      team_hull_damage_dealt REAL,
      team_shield_damage_taken REAL,
      team_hull_damage_taken REAL,
      team_hull_repaired REAL,
      team_net_hull_damage_after_repairs REAL,
      top_damage_player TEXT,
      top_damage_ship TEXT,
      top_damage_dealt_actual REAL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (event_id) REFERENCES stfc_events(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_game_news (
      news_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      category TEXT,
      title TEXT NOT NULL,
      summary TEXT,
      body_text TEXT,
      url TEXT,
      image_url TEXT,
      starts_at TEXT,
      ends_at TEXT,
      published_at TEXT,
      updated_at TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      posted_discord_at TEXT
    );

    CREATE TABLE IF NOT EXISTS stfc_alliance_events (
      event_id TEXT PRIMARY KEY,
      source_news_id TEXT,
      source TEXT NOT NULL,
      event_type TEXT NOT NULL DEFAULT 'news',
      title TEXT NOT NULL,
      description TEXT,
      starts_at TEXT,
      ends_at TEXT,
      published_at TEXT,
      url TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (source_news_id) REFERENCES stfc_game_news(news_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_alliance_event_score_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      alliance_id TEXT,
      event_id TEXT,
      event_title TEXT,
      event_type TEXT,
      starts_at TEXT,
      ends_at TEXT,
      captured_at TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'alliance_event_scores',
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_alliance_event_player_scores (
      snapshot_id TEXT NOT NULL,
      event_id TEXT,
      alliance_id TEXT,
      player_id TEXT,
      player_name TEXT,
      alliance_tag TEXT,
      rank INTEGER,
      score REAL,
      level INTEGER,
      ops_level INTEGER,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (snapshot_id, player_id, player_name),
      FOREIGN KEY (snapshot_id) REFERENCES stfc_alliance_event_score_snapshots(snapshot_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_territory_reminders (
      reminder_id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_client_id INTEGER,
      alliance_id TEXT,
      created_by TEXT,
      zone_number INTEGER NOT NULL,
      system_name TEXT NOT NULL,
      system_id TEXT,
      territory_name TEXT,
      territory_type TEXT,
      starts_at TEXT NOT NULL,
      local_time_label TEXT,
      reminder_offsets_json TEXT NOT NULL,
      note TEXT,
      discord_channel_label TEXT,
      discord_guild_id TEXT,
      discord_channel_id TEXT,
      discord_webhook_url TEXT,
      discord_delivery_mode TEXT NOT NULL DEFAULT 'swatbot',
      recurrence TEXT NOT NULL DEFAULT 'weekly',
      recurrence_interval_days INTEGER NOT NULL DEFAULT 7,
      status TEXT NOT NULL DEFAULT 'scheduled',
      posted_discord_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
    );

    CREATE TABLE IF NOT EXISTS stfc_territory_reminder_deliveries (
      reminder_id INTEGER NOT NULL,
      offset_minutes INTEGER NOT NULL,
      due_at TEXT NOT NULL,
      posted_at TEXT,
      swatbot_posted_at TEXT,
      webhook_posted_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (reminder_id, offset_minutes),
      FOREIGN KEY (reminder_id) REFERENCES stfc_territory_reminders(reminder_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stfc_discord_bind_codes (
      bind_code_id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_client_id INTEGER NOT NULL,
      alliance_id TEXT,
      code_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      claimed_at TEXT,
      claimed_by_guild_id TEXT,
      claimed_by_channel_id TEXT,
      claimed_by_user_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (api_client_id) REFERENCES api_clients(id)
    );

    CREATE TABLE IF NOT EXISTS stfc_game_chat_messages (
      game_chat_message_id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT,
      sender_id TEXT,
      sender_name TEXT,
      channel_id TEXT,
      text TEXT,
      is_alliance INTEGER NOT NULL DEFAULT 0,
      command_prefix TEXT,
      handled INTEGER NOT NULL DEFAULT 0,
      ignored_reason TEXT,
      reply_count INTEGER NOT NULL DEFAULT 0,
      answer_preview TEXT,
      error TEXT,
      captured_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_mod_preset_requests (
      request_id TEXT PRIMARY KEY,
      slot_order INTEGER NOT NULL,
      preset_name TEXT NOT NULL,
      officer_ids_json TEXT NOT NULL,
      payload_json TEXT,
      status TEXT NOT NULL DEFAULT 'sent',
      mod_ok INTEGER,
      mod_reason TEXT,
      sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      acknowledged_at TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_territory_slots (
      slot_id TEXT PRIMARY KEY,
      alliance_id TEXT,
      zone_number INTEGER,
      system_id TEXT,
      system_name TEXT,
      territory_name TEXT,
      territory_type TEXT,
      starts_at TEXT,
      ends_at TEXT,
      state TEXT,
      source TEXT NOT NULL DEFAULT 'territory_slots',
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_tc_zero_node_alerts (
      alert_id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key TEXT NOT NULL UNIQUE,
      player_id TEXT,
      player_name TEXT,
      alliance_id TEXT,
      system_id TEXT,
      system_name TEXT,
      territory_name TEXT,
      zone_number INTEGER,
      coords_x REAL,
      coords_y REAL,
      node_id TEXT,
      node_resource_id TEXT,
      node_amount REAL,
      source TEXT NOT NULL DEFAULT 'tc_zero_node_observation',
      raw_json TEXT,
      first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_announced_at TEXT,
      announce_count INTEGER NOT NULL DEFAULT 0,
      last_send_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS stfc_quick_scans (
      scan_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      player_id TEXT,
      player_name TEXT,
      scan_type TEXT,
      level INTEGER,
      owner_user_id TEXT,
      owner_id TEXT,
      owner_name TEXT,
      owner_level INTEGER,
      owner_alliance_id TEXT,
      num_drydocks INTEGER,
      num_defence_platforms INTEGER,
      current_shield_hp REAL,
      max_shield_hp REAL,
      current_hp REAL,
      max_hp REAL,
      resources_json TEXT,
      shield_triggered_on TEXT,
      shield_expiry_time TEXT,
      ceasefire_broken_at TEXT,
      raw_hex TEXT,
      decoded_json TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_csv_battle_imports (
      import_id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_hash TEXT NOT NULL UNIQUE,
      file_name TEXT,
      player_name TEXT,
      target_name TEXT,
      ship_name TEXT,
      ship_level INTEGER,
      outcome TEXT,
      captain TEXT,
      bridge_officers TEXT,
      below_deck_officers TEXT,
      rounds INTEGER,
      attacks INTEGER,
      damage_dealt REAL,
      damage_taken REAL,
      crit_rate REAL,
      officer_triggers INTEGER,
      score REAL,
      parsed_json TEXT,
      raw_csv TEXT,
      source TEXT NOT NULL DEFAULT 'csv_import',
      uploader_player_id TEXT,
      uploader_alliance_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stfc_asset_refs (
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      display_name TEXT,
      art_id INTEGER,
      source TEXT NOT NULL DEFAULT 'all_json',
      local_path TEXT,
      remote_url TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (entity_type, entity_id)
    );

    CREATE TABLE IF NOT EXISTS stfc_officer_catalog (
      officer_id INTEGER PRIMARY KEY,
      officer_name TEXT,
      faction_id INTEGER,
      faction_name TEXT,
      rarity INTEGER,
      synergy_id INTEGER,
      max_rank INTEGER,
      art_id INTEGER,
      loca_id INTEGER,
      flavor_text TEXT,
      raw_json TEXT
    );

    CREATE TABLE IF NOT EXISTS stfc_officer_ability_catalog (
      officer_id INTEGER NOT NULL,
      officer_name TEXT,
      ability_role TEXT NOT NULL,
      source_field TEXT,
      ability_id INTEGER NOT NULL,
      ability_loca_id INTEGER,
      ability_name TEXT,
      ability_text TEXT,
      ability_title TEXT,
      value_is_percentage INTEGER,
      show_percentage INTEGER,
      value_type INTEGER,
      ranked_is_value_chance INTEGER,
      values_json TEXT,
      raw_json TEXT,
      PRIMARY KEY (officer_id, ability_role)
    );

    CREATE TABLE IF NOT EXISTS stfc_officer_capability_rules (
      rule_id TEXT PRIMARY KEY,
      officer_id INTEGER,
      officer_name TEXT NOT NULL,
      ability_role TEXT,
      capability_type TEXT NOT NULL,
      rule_status TEXT NOT NULL,
      encounter_family TEXT,
      target_family TEXT,
      target_name_pattern TEXT,
      min_target_level INTEGER,
      max_target_level INTEGER,
      requires_officer_name TEXT,
      conflicts_with_officer_name TEXT,
      rule_text TEXT NOT NULL,
      evidence_kind TEXT NOT NULL DEFAULT 'manual',
      source_id TEXT,
      confidence REAL NOT NULL DEFAULT 0.7,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (source_id) REFERENCES stfc_mechanics_sources(source_id)
    );

  `);

    ensureColumn("stfc_parsed_battles", "summary_text", "TEXT");
    ensureColumn("stfc_parsed_battles", "export_text", "TEXT");
    ensureColumn("stfc_parsed_battles", "sections_json", "TEXT");
    ensureColumn("stfc_parsed_battles", "analysis_json", "TEXT");

    ensureColumn("stfc_parsed_ships", "ship_id", "INTEGER");
    ensureColumn("stfc_parsed_ships", "player_id", "TEXT");
    ensureColumn("stfc_parsed_ships", "display_name", "TEXT");
    ensureColumn("stfc_parsed_ships", "ship_index", "INTEGER");
    ensureColumn("stfc_parsed_ships", "ship_name", "TEXT");
    ensureColumn("stfc_parsed_ships", "player_name", "TEXT");
    ensureColumn("stfc_parsed_ships", "ship_level", "INTEGER");
    ensureColumn("stfc_parsed_ships", "initial_hhp", "INTEGER");
    ensureColumn("stfc_parsed_ships", "final_hhp", "INTEGER");
    ensureColumn("stfc_parsed_ships", "max_hhp", "INTEGER");
    ensureColumn("stfc_parsed_ships", "initial_shp", "INTEGER");
    ensureColumn("stfc_parsed_ships", "final_shp", "INTEGER");
    ensureColumn("stfc_parsed_ships", "max_shp", "INTEGER");

    ensureColumn("stfc_parsed_officers", "ship_id", "INTEGER");
    ensureColumn("stfc_parsed_officers", "player_id", "TEXT");
    ensureColumn("stfc_parsed_officers", "fleet_key", "TEXT");
    ensureColumn("stfc_parsed_officers", "officer_name", "TEXT");
    ensureColumn("stfc_parsed_officers", "officer_rank", "INTEGER");
    ensureColumn("stfc_parsed_officers", "officer_level", "INTEGER");
    ensureColumn("stfc_parsed_officers", "level", "INTEGER");
    ensureColumn("stfc_parsed_officers", "rank", "INTEGER");
    ensureColumn("stfc_parsed_officers", "is_captain", "INTEGER");
    ensureColumn("stfc_parsed_officers", "is_bridge", "INTEGER");

    ensureColumn("stfc_parsed_events", "subject_name", "TEXT");
    ensureColumn("stfc_parsed_events", "object_name", "TEXT");
    ensureColumn("stfc_parsed_events", "weapon_name", "TEXT");
    ensureColumn("stfc_parsed_events", "officer_id", "INTEGER");
    ensureColumn("stfc_parsed_events", "officer_name", "TEXT");
    ensureColumn("stfc_parsed_events", "ability_id", "INTEGER");
    ensureColumn("stfc_parsed_events", "ability_name", "TEXT");
    ensureColumn("stfc_parsed_events", "event_text", "TEXT");
    ensureColumn("stfc_parsed_events", "damage_polaron", "REAL");
    ensureColumn("stfc_parsed_events", "damage_polaron_mitigated", "REAL");
    ensureColumn("stfc_parsed_events", "damage_infusion", "REAL");
    ensureColumn("stfc_parsed_events", "damage_infusion_mitigated", "REAL");

    ensureColumn("stfc_game_chat_messages", "answer_preview", "TEXT");

    ensureColumn("stfc_quick_scans", "owner_user_id", "TEXT");
    ensureColumn("stfc_quick_scans", "owner_id", "TEXT");
    ensureColumn("stfc_quick_scans", "owner_name", "TEXT");
    ensureColumn("stfc_quick_scans", "owner_level", "INTEGER");
    ensureColumn("stfc_quick_scans", "owner_alliance_id", "TEXT");
    ensureColumn("stfc_quick_scans", "num_drydocks", "INTEGER");
    ensureColumn("stfc_quick_scans", "num_defence_platforms", "INTEGER");
    ensureColumn("stfc_quick_scans", "current_shield_hp", "REAL");
    ensureColumn("stfc_quick_scans", "max_shield_hp", "REAL");
    ensureColumn("stfc_quick_scans", "current_hp", "REAL");
    ensureColumn("stfc_quick_scans", "max_hp", "REAL");
    ensureColumn("stfc_quick_scans", "resources_json", "TEXT");
    ensureColumn("stfc_quick_scans", "shield_triggered_on", "TEXT");
    ensureColumn("stfc_quick_scans", "shield_expiry_time", "TEXT");
    ensureColumn("stfc_quick_scans", "ceasefire_broken_at", "TEXT");

    ensureColumn("stfc_csv_battle_imports", "uploader_player_id", "TEXT");
    ensureColumn("stfc_csv_battle_imports", "uploader_alliance_id", "TEXT");

    ensureColumn("stfc_events", "uploader_api_client_id", "INTEGER");
    ensureColumn("api_clients", "can_read_mcp", "INTEGER NOT NULL DEFAULT 1");
    ensureColumn("api_clients", "can_write_mcp", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn("api_clients", "battlelogs_shared", "INTEGER NOT NULL DEFAULT 1");
    repairAiRequestLogApiClientForeignKey();
    repairTerritoryReminderApiClientForeignKey();
    ensureColumn("stfc_territory_reminders", "discord_webhook_url", "TEXT");
    ensureColumn("stfc_territory_reminders", "discord_guild_id", "TEXT");
    ensureColumn("stfc_territory_reminders", "discord_channel_id", "TEXT");
    ensureColumn("stfc_territory_reminders", "discord_delivery_mode", "TEXT NOT NULL DEFAULT 'swatbot'");
    ensureColumn("stfc_territory_reminders", "recurrence", "TEXT NOT NULL DEFAULT 'weekly'");
    ensureColumn("stfc_territory_reminders", "recurrence_interval_days", "INTEGER NOT NULL DEFAULT 7");
    ensureColumn("stfc_territory_reminder_deliveries", "swatbot_posted_at", "TEXT");
    ensureColumn("stfc_territory_reminder_deliveries", "webhook_posted_at", "TEXT");

    if (objectExists("tc_discord_bindings", "table")) {
        db.exec(`
          UPDATE stfc_territory_reminders
          SET discord_guild_id = (
                SELECT b.guild_id
                FROM tc_discord_bindings b
                JOIN api_clients c ON c.api_key = b.stfc_api_key
                WHERE c.id = stfc_territory_reminders.api_client_id
                  AND b.enabled = 1
                ORDER BY datetime(b.updated_at) DESC
                LIMIT 1
              ),
              discord_channel_id = (
                SELECT b.channel_id
                FROM tc_discord_bindings b
                JOIN api_clients c ON c.api_key = b.stfc_api_key
                WHERE c.id = stfc_territory_reminders.api_client_id
                  AND b.enabled = 1
                ORDER BY datetime(b.updated_at) DESC
                LIMIT 1
              )
          WHERE COALESCE(discord_delivery_mode, 'swatbot') IN ('swatbot', 'both')
            AND (discord_guild_id IS NULL OR discord_channel_id IS NULL);
        `);
    }

    seedMechanicsKnowledge();

    db.exec(`
      INSERT OR IGNORE INTO stfc_mechanics_aliases
        (alias, canonical_type, canonical_id, canonical_name, notes, source_id, confidence)
      VALUES
        ('mar', 'target_family', NULL, 'MAR Encounter Family', 'Raw MAR prefix; use mar_hostile for mar## and mar_armada for mar_.', NULL, 0.7),
        ('mar##', 'target_family', NULL, 'MAR Hostile', 'Raw target ids like mar72 are hostiles.', NULL, 0.9),
        ('mar_hostile', 'target_family', NULL, 'MAR Hostile', 'Canonical target family for raw ids like mar72.', NULL, 0.9),
        ('mar_', 'target_family', NULL, 'MAR Armada', 'Raw target ids beginning mar_ are armadas.', NULL, 0.9),
        ('mar_armada', 'target_family', NULL, 'MAR Armada', 'Canonical target family for raw ids beginning mar_.', NULL, 0.9),
        ('npc', 'target_family', NULL, 'Generic Hostile', 'Raw target family seen in battle logs.', NULL, 0.7),
        ('vger', 'target_family', NULL, 'V''ger Hostile', 'Community shorthand for V''ger hostiles. Do not map this to mar_ armadas.', NULL, 0.8),
        ('v''ger', 'target_family', NULL, 'V''ger Hostile', 'Canonical spelling for V''ger hostiles. Do not map this to mar_ armadas.', NULL, 0.9),
        ('vger l72', 'target_family', NULL, 'V''ger Hostile L72', 'Use the hostile catalog / target resolver for V''ger hostiles at level 72; mar_72 is an armada marker, not V''ger.', NULL, 0.9),
        ('v''ger l72', 'target_family', NULL, 'V''ger Hostile L72', 'Use the hostile catalog / target resolver for V''ger hostiles at level 72; mar_72 is an armada marker, not V''ger.', NULL, 0.9),
        ('solomada', 'encounter_family', NULL, 'Solo Armada', 'Community shorthand for solo armada style encounter.', NULL, 0.85),
        ('solo armada', 'encounter_family', NULL, 'Solo Armada', 'Common wording for solo armada / solomada encounters.', NULL, 0.85),
        ('vengeance', 'ship', NULL, 'U.S.S. Vengeance', 'Common ship shorthand.', NULL, 0.9),
        ('enterprise e', 'ship', NULL, 'U.S.S. Enterprise-E', 'Common ship shorthand.', NULL, 0.9),
        ('eprise e', 'ship', NULL, 'U.S.S. Enterprise-E', 'Common typo/shorthand.', NULL, 0.7),
        ('revenant', 'ship', NULL, 'SS Revenant', 'Common ship shorthand.', NULL, 0.9),
        ('critical mit', 'stat', NULL, 'Critical Mitigation', 'Common stat shorthand.', NULL, 0.9),
        ('crit mit', 'stat', NULL, 'Critical Mitigation', 'Common stat shorthand.', NULL, 0.9),
        ('iso', 'stat', NULL, 'Isolytic Damage', 'Common stat shorthand.', NULL, 0.85);

      UPDATE stfc_mechanics_aliases
      SET canonical_name = 'MAR Encounter Family',
          notes = 'Raw MAR prefix; use mar_hostile for mar## and mar_armada for mar_.',
          confidence = 0.7,
          updated_at = CURRENT_TIMESTAMP
      WHERE alias = 'mar';

      UPDATE stfc_mechanics_aliases
      SET canonical_type = 'target_family',
          canonical_name = 'V''ger Hostile',
          notes = 'V''ger is a hostile family. Do not map this to mar_ armadas.',
          updated_at = CURRENT_TIMESTAMP
      WHERE alias IN ('vger', 'v''ger', 'vger l72', 'v''ger l72');

      UPDATE stfc_mechanics_aliases
      SET canonical_type = 'encounter_family',
          canonical_name = 'Solo Armada',
          notes = 'Common wording for solo armada / solomada encounters.',
          updated_at = CURRENT_TIMESTAMP
      WHERE alias IN ('solomada', 'solo armada');
    `);

    // Indexing
    // Indexing
    db.exec(`
    -- This works because stfc_parsed_battles HAS a column named 'id' (PK)
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_battles_id ON stfc_parsed_battles(id);
    CREATE INDEX IF NOT EXISTS idx_stfc_events_uploader_client ON stfc_events(uploader_api_client_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_events_uploader_player ON stfc_events(uploader_player_id);
    CREATE INDEX IF NOT EXISTS idx_api_clients_player_sharing ON api_clients(player_id, battlelogs_shared, is_active);
    CREATE INDEX IF NOT EXISTS idx_stfc_feedback_created ON stfc_feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_feedback_status ON stfc_feedback(status, created_at DESC);
    
    -- This works because you added event_id to battles
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_battles_eid ON stfc_parsed_battles(event_id);
    
    -- FIXED: Ships and Officers DON'T have a column named 'id' anymore
    -- They use 'event_id' to link back to stfc_events(id)
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_ships_eid ON stfc_parsed_ships(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_ships_player_event ON stfc_parsed_ships(player_id, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_ships_display_event ON stfc_parsed_ships(display_name, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_ships_side_event ON stfc_parsed_ships(side, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_crew_target ON stfc_parsed_battle_targets(loca_id,hull_id,parsed_level,side,event_id DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_battle_targets_event ON stfc_parsed_battle_targets(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_battle_targets_name ON stfc_parsed_battle_targets(parsed_name, parsed_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_battle_targets_family ON stfc_parsed_battle_targets(target_family, parsed_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_officers_eid ON stfc_parsed_officers(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_events_eid ON stfc_parsed_events(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_events_eid_verb ON stfc_parsed_events(event_id, verb);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_events_verb_eid ON stfc_parsed_events(verb, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_events_subject ON stfc_parsed_events(event_id, subject);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_events_object ON stfc_parsed_events(event_id, object_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_ships_eid_ship ON stfc_parsed_ships(event_id, ship_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_hostile_rep_gains_event ON stfc_hostile_rep_gains(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_hostile_rep_gains_target ON stfc_hostile_rep_gains(target_family, target_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_hostile_rep_gains_resource ON stfc_hostile_rep_gains(resource_name, faction_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_recent_ship_builds_event ON stfc_recent_ship_builds(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_recent_ship_builds_type_event ON stfc_recent_ship_builds(battle_type, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_recent_ship_builds_target_event ON stfc_recent_ship_builds(target_family, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_recent_ship_builds_player_event ON stfc_recent_ship_builds(player_name, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_active_modifiers_event ON stfc_battle_active_modifiers(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_active_modifiers_ship ON stfc_battle_active_modifiers(event_id, ship_id, side);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_active_modifiers_buff ON stfc_battle_active_modifiers(buff_id, activator_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_active_modifiers_timed ON stfc_battle_active_modifiers(is_timed, event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_group_armada_participants_event ON stfc_group_armada_participants(event_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_group_armada_participants_player ON stfc_group_armada_participants(player_name, player_id, battle_time DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_group_armada_participants_target ON stfc_group_armada_participants(armada_target_family, armada_target_level, battle_time DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_group_armada_summary_time ON stfc_group_armada_summary(battle_time DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_group_armada_summary_target ON stfc_group_armada_summary(armada_target_family, armada_target_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_hostile_matches_name ON stfc_battle_hostile_matches(hostile_family, target_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_hostile_matches_target ON stfc_battle_hostile_matches(target_player_id, target_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_encounter_rules_type ON stfc_encounter_rules(encounter_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_recommended_crews_type ON stfc_recommended_crews(encounter_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_stat_sources_stat ON stfc_stat_sources(stat_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_expectation_profiles_type ON stfc_expectation_profiles(encounter_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_mechanics_aliases_type ON stfc_mechanics_aliases(canonical_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_game_news_published ON stfc_game_news(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_game_news_source ON stfc_game_news(source, category);
    CREATE INDEX IF NOT EXISTS idx_stfc_alliance_events_starts ON stfc_alliance_events(starts_at DESC, published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_alliance_event_scores_event ON stfc_alliance_event_player_scores(event_id, score DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_alliance_event_scores_player ON stfc_alliance_event_player_scores(player_name, player_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_alliance_event_snapshots_time ON stfc_alliance_event_score_snapshots(captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_territory_reminders_alliance_time ON stfc_territory_reminders(alliance_id, starts_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_territory_reminders_system ON stfc_territory_reminders(system_name, zone_number, starts_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_territory_reminder_deliveries_due ON stfc_territory_reminder_deliveries(posted_at, due_at);
    CREATE INDEX IF NOT EXISTS idx_stfc_discord_bind_codes_expires ON stfc_discord_bind_codes(expires_at, claimed_at);
    CREATE INDEX IF NOT EXISTS idx_stfc_territory_slots_alliance_time ON stfc_territory_slots(alliance_id, starts_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_territory_slots_system ON stfc_territory_slots(system_name, zone_number);
    CREATE INDEX IF NOT EXISTS idx_stfc_tc_zero_node_alerts_seen ON stfc_tc_zero_node_alerts(last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_tc_zero_node_alerts_player ON stfc_tc_zero_node_alerts(player_id, player_name, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_quick_scans_player ON stfc_quick_scans(player_name, player_id);
    CREATE INDEX IF NOT EXISTS idx_stfc_quick_scans_created ON stfc_quick_scans(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_csv_battle_imports_created ON stfc_csv_battle_imports(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_csv_battle_imports_player ON stfc_csv_battle_imports(player_name, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_csv_battle_imports_ship ON stfc_csv_battle_imports(ship_name, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_csv_battle_imports_target ON stfc_csv_battle_imports(target_name, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_catalog_name ON stfc_officer_catalog(officer_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_catalog_faction ON stfc_officer_catalog(faction_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_ability_catalog_officer ON stfc_officer_ability_catalog(officer_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_ability_catalog_ability ON stfc_officer_ability_catalog(ability_id, ability_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_ability_catalog_role ON stfc_officer_ability_catalog(ability_role);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_capability_rules_officer ON stfc_officer_capability_rules(officer_name, ability_role);
    CREATE INDEX IF NOT EXISTS idx_stfc_officer_capability_rules_context ON stfc_officer_capability_rules(encounter_family, target_family, min_target_level, max_target_level);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_profile_snapshots_player ON stfc_player_profile_snapshots(player_name, player_id, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_profile_snapshots_client ON stfc_player_profile_snapshots(api_client_id, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_ship_snapshots_player ON stfc_player_ship_snapshots(player_name, player_id, ship_name, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_officer_snapshots_player ON stfc_player_officer_snapshots(player_name, player_id, officer_name, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_research_snapshots_name ON stfc_player_research_snapshots(research_name, category);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_building_snapshots_name ON stfc_player_building_snapshots(building_name);
    CREATE INDEX IF NOT EXISTS idx_stfc_player_modifier_snapshots_name ON stfc_player_modifier_snapshots(modifier_name, source_type);
    CREATE INDEX IF NOT EXISTS idx_stfc_battle_build_context_snapshot ON stfc_battle_build_context(snapshot_id);
    
    CREATE INDEX IF NOT EXISTS idx_stfc_parsed_battles_time ON stfc_parsed_battles(battle_time DESC);

    DROP VIEW IF EXISTS stfc_mcp_data_catalog;
    DROP VIEW IF EXISTS stfc_battle_active_modifier_details;
    DROP VIEW IF EXISTS stfc_prediction_confidence;
    DROP VIEW IF EXISTS stfc_battle_prediction_context;
    DROP VIEW IF EXISTS stfc_latest_player_modifier_snapshot;
    DROP VIEW IF EXISTS stfc_latest_player_officer_snapshot;
    DROP VIEW IF EXISTS stfc_latest_player_ship_snapshot;
    DROP VIEW IF EXISTS stfc_latest_player_profile;
    DROP VIEW IF EXISTS stfc_mechanics_catalog;
    DROP VIEW IF EXISTS stfc_expectation_profile_details;
    DROP VIEW IF EXISTS stfc_battle_evidence_summary;
    DROP VIEW IF EXISTS stfc_pvp_battle_evidence;
    DROP VIEW IF EXISTS stfc_player_ship_baseline;
    DROP VIEW IF EXISTS stfc_comparison_groups;
    DROP VIEW IF EXISTS stfc_battle_quality;
    DROP VIEW IF EXISTS stfc_entity_alias_catalog;
    DROP VIEW IF EXISTS stfc_hostile_ability_catalog;
    DROP VIEW IF EXISTS stfc_hostile_component_catalog;
    DROP VIEW IF EXISTS stfc_battle_hostile_profile;
    DROP VIEW IF EXISTS stfc_hostile_catalog;
    DROP VIEW IF EXISTS stfc_game_entity_catalog;
    DROP VIEW IF EXISTS stfc_encounter_score_summary;
    DROP VIEW IF EXISTS stfc_encounter_scored_battles;
    DROP VIEW IF EXISTS stfc_build_difference_summary;
    DROP VIEW IF EXISTS stfc_officer_observed_impact;
    DROP VIEW IF EXISTS stfc_observed_crew_performance;
    DROP VIEW IF EXISTS stfc_positional_crew_loadouts;
    DROP VIEW IF EXISTS powerbi_crew_results_by_encounter;
    DROP VIEW IF EXISTS powerbi_battle_facts;
    DROP VIEW IF EXISTS stfc_comparable_battles;
    DROP VIEW IF EXISTS stfc_crew_setup_summary;
    DROP VIEW IF EXISTS stfc_ship_build_snapshot;
    DROP VIEW IF EXISTS stfc_battle_context;
    DROP VIEW IF EXISTS stfc_battle_mcp_summary;
    DROP VIEW IF EXISTS stfc_battle_player_summary;
    DROP VIEW IF EXISTS stfc_ship_battle_summary;
    DROP VIEW IF EXISTS stfc_officer_trigger_summary;
    DROP VIEW IF EXISTS stfc_attack_mitigation;
    DROP VIEW IF EXISTS stfc_battle_repair_summary;
    DROP VIEW IF EXISTS stfc_hull_repair;

    CREATE VIEW stfc_hull_repair AS
    SELECT
      pe.rowid AS parsed_event_id,
      pe.event_id,
      pb.battle_id,
      pb.battle_time,
      pb.initiator_id,
      pb.target_id,
      pe.round_num,
      pe.subround_num,
      pe.event_index,
      CAST(pe.subject AS TEXT) AS ship_id,
      pe.subject_name,
      pe.value AS hull_repaired,
      pe.event_text
    FROM stfc_parsed_events pe
    JOIN stfc_parsed_battles pb ON pb.event_id = pe.event_id
    WHERE pe.verb = 'hull_repair';

    CREATE VIEW stfc_attack_mitigation AS
    WITH attack_base AS (
      SELECT
        pe.rowid AS parsed_event_id,
        pe.event_id,
        pb.battle_id,
        pb.battle_time,
        pe.round_num,
        pe.subround_num,
        pe.event_index,
        CAST(pe.subject AS TEXT) AS attacker_ship_id,
        pe.subject_name AS attacker_name,
        CAST(pe.object_id AS TEXT) AS defender_ship_id,
        pe.object_name AS defender_name,
        CAST(pe.weapon_id AS TEXT) AS weapon_id,
        pe.weapon_name,
        COALESCE(pe.damage_to_shp, 0) AS shield_damage_taken,
        COALESCE(pe.damage_to_hhp, 0) AS hull_damage_taken,
        COALESCE(pe.damage_to_shp, 0) + COALESCE(pe.damage_to_hhp, 0) AS actual_damage_taken,
        COALESCE(pe.damage_std_mitigated, 0) AS std_damage_mitigated,
        COALESCE(pe.damage_iso, 0) AS iso_damage_unmitigated,
        COALESCE(pe.damage_iso_mitigated, 0) AS iso_damage_mitigated,
        COALESCE(pe.damage_apex_mitigated, 0) AS apex_damage_mitigated,
        COALESCE(pe.damage_polaron, 0) AS polaron_damage_total,
        COALESCE(pe.damage_polaron_mitigated, 0) AS polaron_damage_mitigated,
        COALESCE(pe.damage_infusion, 0) AS infusion_damage_total,
        COALESCE(pe.damage_infusion_mitigated, 0) AS infusion_damage_mitigated,
        pe.crit
      FROM stfc_parsed_events pe
      JOIN stfc_parsed_battles pb ON pb.event_id = pe.event_id
      WHERE pe.verb = 'attack'
    ),
    calculated AS (
      SELECT
        *,
        actual_damage_taken + std_damage_mitigated + iso_damage_mitigated + apex_damage_mitigated
          + polaron_damage_mitigated + infusion_damage_mitigated AS total_damage_before_mitigation,
        iso_damage_unmitigated + iso_damage_mitigated AS iso_damage_total,
        MAX(0, actual_damage_taken + std_damage_mitigated + iso_damage_mitigated + apex_damage_mitigated
          + polaron_damage_mitigated + infusion_damage_mitigated
          - (iso_damage_unmitigated + iso_damage_mitigated) - polaron_damage_total - infusion_damage_total) AS std_damage_total,
        actual_damage_taken + apex_damage_mitigated AS damage_before_apex
      FROM attack_base
    )
    SELECT
      *,
      std_damage_total - std_damage_mitigated AS std_damage_unmitigated,
      std_damage_mitigated / NULLIF(std_damage_total, 0) AS std_mitigation_pct,
      iso_damage_mitigated / NULLIF(iso_damage_total, 0) AS iso_mitigation_pct,
      polaron_damage_total - polaron_damage_mitigated AS polaron_damage_unmitigated,
      infusion_damage_total - infusion_damage_mitigated AS infusion_damage_unmitigated,
      polaron_damage_mitigated / NULLIF(polaron_damage_total, 0) AS polaron_mitigation_pct,
      infusion_damage_mitigated / NULLIF(infusion_damage_total, 0) AS infusion_mitigation_pct,
      apex_damage_mitigated / NULLIF(damage_before_apex, 0) AS apex_mitigation_pct,
      1 - (actual_damage_taken / NULLIF(total_damage_before_mitigation, 0)) AS overall_mitigation_pct,
      shield_damage_taken / NULLIF(actual_damage_taken, 0) AS shield_damage_share,
      hull_damage_taken / NULLIF(actual_damage_taken, 0) AS hull_damage_share
    FROM calculated;

    CREATE VIEW stfc_battle_repair_summary AS
    WITH repairs AS (
      SELECT
        event_id,
        COUNT(*) AS repair_events,
        COUNT(DISTINCT round_num) AS repair_rounds,
        SUM(value) AS total_repair
      FROM stfc_parsed_events
      WHERE verb = 'hull_repair'
      GROUP BY event_id
    ),
    round_counts AS (
      SELECT
        event_id,
        COUNT(DISTINCT round_num) AS rounds
      FROM stfc_parsed_events
      WHERE round_num IS NOT NULL
      GROUP BY event_id
    )
    SELECT
      pb.event_id,
      pb.battle_id,
      pb.battle_time,
      pb.initiator_id,
      pb.target_id,
      COALESCE(CAST(rc.rounds AS REAL), CAST(pb.rounds AS REAL)) AS total_rounds,
      COALESCE(r.repair_events, 0) AS repair_events,
      COALESCE(r.repair_rounds, 0) AS repair_rounds,
      COALESCE(r.total_repair, 0) AS total_repair,
      COALESCE(r.total_repair, 0) / NULLIF(COALESCE(CAST(rc.rounds AS REAL), CAST(pb.rounds AS REAL)), 0) AS avg_repair_per_round,
      r.total_repair / NULLIF(CAST(r.repair_rounds AS REAL), 0) AS avg_repair_per_repair_round
    FROM stfc_parsed_battles pb
    LEFT JOIN repairs r ON r.event_id = pb.event_id
    LEFT JOIN round_counts rc ON rc.event_id = pb.event_id;

    CREATE VIEW stfc_ship_battle_summary AS
    WITH ship_keys AS (
      SELECT event_id, CAST(ship_id AS TEXT) AS ship_id FROM stfc_parsed_ships WHERE ship_id IS NOT NULL
      UNION
      SELECT event_id, attacker_ship_id FROM stfc_attack_mitigation WHERE attacker_ship_id IS NOT NULL
      UNION
      SELECT event_id, defender_ship_id FROM stfc_attack_mitigation WHERE defender_ship_id IS NOT NULL
      UNION
      SELECT event_id, ship_id FROM stfc_hull_repair WHERE ship_id IS NOT NULL
      UNION
      SELECT event_id, CAST(subject AS TEXT) FROM stfc_parsed_events WHERE verb = 'hull_melt' AND subject IS NOT NULL
      UNION
      SELECT event_id, CAST(object_id AS TEXT) FROM stfc_parsed_events WHERE verb = 'hull_melt' AND object_id IS NOT NULL
    ),
    melt_out AS (
      SELECT event_id, CAST(subject AS TEXT) AS ship_id, SUM(COALESCE(damage_to_hhp, 0)) AS landed, SUM(COALESCE(value, damage_to_hhp, 0)) AS generated
      FROM stfc_parsed_events WHERE verb = 'hull_melt' GROUP BY event_id, CAST(subject AS TEXT)
    ),
    melt_in AS (
      SELECT event_id, CAST(object_id AS TEXT) AS ship_id, SUM(COALESCE(damage_to_hhp, 0)) AS landed, SUM(COALESCE(value, damage_to_hhp, 0)) AS generated
      FROM stfc_parsed_events WHERE verb = 'hull_melt' GROUP BY event_id, CAST(object_id AS TEXT)
    ),
    outgoing AS (
      SELECT
        event_id,
        attacker_ship_id AS ship_id,
        COUNT(*) AS attacks_dealt,
        SUM(actual_damage_taken) AS damage_dealt_actual,
        SUM(shield_damage_taken) AS shield_damage_dealt,
        SUM(hull_damage_taken) AS hull_damage_dealt,
        SUM(total_damage_before_mitigation) AS damage_dealt_before_mitigation,
        SUM(std_damage_mitigated) AS std_damage_mitigated_by_target,
        SUM(iso_damage_mitigated) AS iso_damage_mitigated_by_target,
        SUM(apex_damage_mitigated) AS apex_damage_mitigated_by_target,
        SUM(polaron_damage_total) AS polaron_damage_dealt,
        SUM(infusion_damage_total) AS infusion_damage_dealt,
        SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) AS crits_dealt
      FROM stfc_attack_mitigation
      GROUP BY event_id, attacker_ship_id
    ),
    incoming AS (
      SELECT
        event_id,
        defender_ship_id AS ship_id,
        COUNT(*) AS attacks_taken,
        SUM(actual_damage_taken) AS damage_taken_actual,
        SUM(shield_damage_taken) AS shield_damage_taken,
        SUM(hull_damage_taken) AS hull_damage_taken,
        SUM(total_damage_before_mitigation) AS damage_taken_before_mitigation,
        SUM(std_damage_mitigated) AS std_damage_mitigated,
        SUM(iso_damage_mitigated) AS iso_damage_mitigated,
        SUM(apex_damage_mitigated) AS apex_damage_mitigated,
        SUM(polaron_damage_total) AS polaron_damage_taken,
        SUM(polaron_damage_mitigated) AS polaron_damage_mitigated,
        SUM(infusion_damage_total) AS infusion_damage_taken,
        SUM(infusion_damage_mitigated) AS infusion_damage_mitigated,
        AVG(std_mitigation_pct) AS avg_std_mitigation_pct,
        AVG(iso_mitigation_pct) AS avg_iso_mitigation_pct,
        AVG(apex_mitigation_pct) AS avg_apex_mitigation_pct,
        AVG(overall_mitigation_pct) AS avg_overall_mitigation_pct,
        SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) AS crits_taken
      FROM stfc_attack_mitigation
      GROUP BY event_id, defender_ship_id
    ),
    repairs AS (
      SELECT
        event_id,
        ship_id,
        COUNT(*) AS repair_events,
        COUNT(DISTINCT round_num) AS repair_rounds,
        SUM(hull_repaired) AS hull_repaired
      FROM stfc_hull_repair
      GROUP BY event_id, ship_id
    ),
    ship_meta AS (
      SELECT
        event_id,
        CAST(ship_id AS TEXT) AS ship_id,
        MAX(side) AS side,
        MAX(display_name) AS display_name,
        MAX(player_id) AS player_id,
        MAX(player_name) AS player_name,
        MAX(ship_name) AS ship_name,
        MAX(ship_level) AS ship_level,
        MAX(hull_id) AS hull_id,
        MAX(initial_hhp) AS initial_hhp,
        MAX(final_hhp) AS final_hhp,
        MAX(max_hhp) AS max_hhp,
        MAX(initial_shp) AS initial_shp,
        MAX(final_shp) AS final_shp,
        MAX(max_shp) AS max_shp
      FROM stfc_parsed_ships
      GROUP BY event_id, CAST(ship_id AS TEXT)
    )
    SELECT
      sk.event_id,
      pb.battle_id,
      pb.battle_time,
      sk.ship_id,
      sm.side,
      COALESCE(sm.display_name, o.ship_id, i.ship_id, r.ship_id, sk.ship_id) AS display_name,
      sm.player_id,
      sm.player_name,
      sm.ship_name,
      sm.ship_level,
      sm.hull_id,
      sm.initial_hhp,
      sm.final_hhp,
      sm.max_hhp,
      sm.initial_shp,
      sm.final_shp,
      sm.max_shp,
      COALESCE(o.attacks_dealt, 0) AS attacks_dealt,
      COALESCE(i.attacks_taken, 0) AS attacks_taken,
      COALESCE(o.damage_dealt_actual, 0) + COALESCE(mo.landed, 0) AS damage_dealt_actual,
      COALESCE(o.shield_damage_dealt, 0) AS shield_damage_dealt,
      COALESCE(o.hull_damage_dealt, 0) + COALESCE(mo.landed, 0) AS hull_damage_dealt,
      COALESCE(o.damage_dealt_before_mitigation, 0) + COALESCE(mo.generated, 0) AS damage_dealt_before_mitigation,
      COALESCE(i.damage_taken_actual, 0) + COALESCE(mi.landed, 0) AS damage_taken_actual,
      COALESCE(i.shield_damage_taken, 0) AS shield_damage_taken,
      COALESCE(i.hull_damage_taken, 0) + COALESCE(mi.landed, 0) AS hull_damage_taken,
      COALESCE(i.damage_taken_before_mitigation, 0) + COALESCE(mi.generated, 0) AS damage_taken_before_mitigation,
      COALESCE(i.std_damage_mitigated, 0) AS std_damage_mitigated,
      COALESCE(i.iso_damage_mitigated, 0) AS iso_damage_mitigated,
      COALESCE(i.apex_damage_mitigated, 0) AS apex_damage_mitigated,
      COALESCE(o.polaron_damage_dealt, 0) AS polaron_damage_dealt,
      COALESCE(o.infusion_damage_dealt, 0) AS infusion_damage_dealt,
      COALESCE(i.polaron_damage_taken, 0) AS polaron_damage_taken,
      COALESCE(i.polaron_damage_mitigated, 0) AS polaron_damage_mitigated,
      COALESCE(i.infusion_damage_taken, 0) AS infusion_damage_taken,
      COALESCE(i.infusion_damage_mitigated, 0) AS infusion_damage_mitigated,
      i.avg_std_mitigation_pct,
      i.avg_iso_mitigation_pct,
      i.avg_apex_mitigation_pct,
      i.avg_overall_mitigation_pct,
      COALESCE(o.crits_dealt, 0) AS crits_dealt,
      COALESCE(i.crits_taken, 0) AS crits_taken,
      COALESCE(r.repair_events, 0) AS repair_events,
      COALESCE(r.repair_rounds, 0) AS repair_rounds,
      COALESCE(r.hull_repaired, 0) AS hull_repaired,
      COALESCE(i.hull_damage_taken, 0) + COALESCE(mi.landed, 0) - COALESCE(r.hull_repaired, 0) AS net_hull_damage_after_repairs,
      COALESCE(mo.landed, 0) AS hull_melt_damage_dealt,
      COALESCE(mi.landed, 0) AS hull_melt_damage_taken
    FROM ship_keys sk
    JOIN stfc_parsed_battles pb ON pb.event_id = sk.event_id
    LEFT JOIN ship_meta sm ON sm.event_id = sk.event_id AND sm.ship_id = sk.ship_id
    LEFT JOIN outgoing o ON o.event_id = sk.event_id AND o.ship_id = sk.ship_id
    LEFT JOIN incoming i ON i.event_id = sk.event_id AND i.ship_id = sk.ship_id
    LEFT JOIN repairs r ON r.event_id = sk.event_id AND r.ship_id = sk.ship_id
    LEFT JOIN melt_out mo ON mo.event_id = sk.event_id AND mo.ship_id = sk.ship_id
    LEFT JOIN melt_in mi ON mi.event_id = sk.event_id AND mi.ship_id = sk.ship_id;

    CREATE VIEW stfc_officer_trigger_summary AS
    SELECT
      pe.event_id,
      pb.battle_id,
      pb.battle_time,
      CAST(pe.subject AS TEXT) AS ship_id,
      pe.subject_name,
      pe.officer_id,
      pe.officer_name,
      pe.ability_id,
      pe.ability_name,
      COUNT(*) AS trigger_count,
      MIN(pe.round_num) AS first_trigger_round,
      MAX(pe.round_num) AS last_trigger_round,
      SUM(COALESCE(pe.value, 0)) AS total_value
    FROM stfc_parsed_events pe
    JOIN stfc_parsed_battles pb ON pb.event_id = pe.event_id
    WHERE pe.verb = 'ability'
    GROUP BY
      pe.event_id,
      pb.battle_id,
      pb.battle_time,
      CAST(pe.subject AS TEXT),
      pe.subject_name,
      pe.officer_id,
      pe.officer_name,
      pe.ability_id,
      pe.ability_name;

    CREATE VIEW stfc_battle_player_summary AS
    SELECT
      event_id,
      battle_id,
      battle_time,
      MAX(CASE WHEN side = 'initiator' THEN display_name END) AS player_display_name,
      MAX(CASE WHEN side = 'initiator' THEN player_id END) AS player_id,
      MAX(CASE WHEN side = 'initiator' THEN player_name END) AS player_name,
      MAX(CASE WHEN side = 'initiator' THEN ship_id END) AS player_ship_id,
      MAX(CASE WHEN side = 'initiator' THEN ship_name END) AS player_ship_name,
      MAX(CASE WHEN side = 'initiator' THEN ship_level END) AS player_ship_level,
      SUM(CASE WHEN side = 'initiator' THEN damage_dealt_actual ELSE 0 END) AS player_damage_dealt_actual,
      SUM(CASE WHEN side = 'initiator' THEN shield_damage_dealt ELSE 0 END) AS player_shield_damage_dealt,
      SUM(CASE WHEN side = 'initiator' THEN hull_damage_dealt ELSE 0 END) AS player_hull_damage_dealt,
      SUM(CASE WHEN side = 'initiator' THEN damage_taken_actual ELSE 0 END) AS player_damage_taken_actual,
      SUM(CASE WHEN side = 'initiator' THEN shield_damage_taken ELSE 0 END) AS player_shield_damage_taken,
      SUM(CASE WHEN side = 'initiator' THEN hull_damage_taken ELSE 0 END) AS player_hull_damage_taken,
      SUM(CASE WHEN side = 'initiator' THEN damage_taken_before_mitigation ELSE 0 END) AS player_damage_taken_before_mitigation,
      SUM(CASE WHEN side = 'initiator' THEN attacks_dealt ELSE 0 END) AS player_attacks_dealt,
      SUM(CASE WHEN side = 'initiator' THEN attacks_taken ELSE 0 END) AS player_attacks_taken,
      SUM(CASE WHEN side = 'initiator' THEN crits_dealt ELSE 0 END) AS player_crits_dealt,
      SUM(CASE WHEN side = 'initiator' THEN crits_taken ELSE 0 END) AS player_crits_taken,
      SUM(CASE WHEN side = 'initiator' THEN hull_repaired ELSE 0 END) AS player_hull_repaired,
      SUM(CASE WHEN side = 'initiator' THEN net_hull_damage_after_repairs ELSE 0 END) AS player_net_hull_damage_after_repairs,
      AVG(CASE WHEN side = 'initiator' THEN avg_overall_mitigation_pct END) AS player_avg_overall_mitigation_pct,
      MAX(CASE WHEN side = 'initiator' THEN initial_hhp END) AS player_initial_hhp,
      MAX(CASE WHEN side = 'initiator' THEN final_hhp END) AS player_final_hhp,
      MAX(CASE WHEN side = 'target' THEN initial_hhp END) AS target_initial_hhp,
      MAX(CASE WHEN side = 'target' THEN final_hhp END) AS target_final_hhp,
      CASE
        WHEN MAX(CASE WHEN side = 'target' THEN final_hhp END) <= 0
         AND COALESCE(MAX(CASE WHEN side = 'initiator' THEN final_hhp END), 0) > 0
        THEN 1
        WHEN MAX(CASE WHEN side = 'initiator' THEN final_hhp END) <= 0
         AND COALESCE(MAX(CASE WHEN side = 'target' THEN final_hhp END), 0) > 0
        THEN 0
        ELSE NULL
      END AS inferred_initiator_wins,
      SUM(CASE WHEN side = 'initiator' THEN damage_dealt_actual ELSE 0 END)
        / NULLIF(SUM(CASE WHEN side = 'initiator' THEN damage_taken_actual ELSE 0 END), 0)
        AS player_damage_exchange_ratio
    FROM stfc_ship_battle_summary
    GROUP BY event_id, battle_id, battle_time;

    CREATE VIEW stfc_battle_mcp_summary AS
    WITH attacks AS (
      SELECT
        event_id,
        COUNT(*) AS attack_events,
        SUM(actual_damage_taken) AS actual_damage_taken,
        SUM(shield_damage_taken) AS shield_damage_taken,
        SUM(hull_damage_taken) AS hull_damage_taken,
        SUM(total_damage_before_mitigation) AS damage_before_mitigation,
        AVG(overall_mitigation_pct) AS avg_overall_mitigation_pct,
        AVG(std_mitigation_pct) AS avg_std_mitigation_pct,
        AVG(iso_mitigation_pct) AS avg_iso_mitigation_pct,
        AVG(apex_mitigation_pct) AS avg_apex_mitigation_pct,
        SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) AS crit_events
      FROM stfc_attack_mitigation
      GROUP BY event_id
    ),
    round_counts AS (
      SELECT
        event_id,
        COUNT(DISTINCT round_num) AS rounds,
        COUNT(DISTINCT CASE
          WHEN subround_num IS NOT NULL AND subround_num > 0
          THEN printf('%s:%s', round_num, subround_num)
        END) AS sub_rounds
      FROM stfc_parsed_events
      WHERE round_num IS NOT NULL
      GROUP BY event_id
    )
    SELECT
      pb.event_id,
      pb.battle_id,
      pb.battle_time,
      pb.initiator_id,
      pb.target_id,
      pb.initiator_wins,
      COALESCE(CAST(rc.rounds AS REAL), CAST(pb.rounds AS REAL)) AS rounds,
      COALESCE(CAST(rc.sub_rounds AS REAL), CAST(pb.sub_rounds AS REAL)) AS sub_rounds,
      CAST(pb.attacks AS REAL) AS attacks_reported,
      COALESCE(a.attack_events, 0) AS attack_events,
      (
        SELECT COUNT(*)
        FROM stfc_parsed_ships ps
        WHERE ps.event_id = pb.event_id
      ) AS ship_count,
      COALESCE(a.actual_damage_taken, 0) AS actual_damage_taken,
      COALESCE(a.actual_damage_taken, 0) AS battle_actual_damage_taken,
      COALESCE(a.shield_damage_taken, 0) AS shield_damage_taken,
      COALESCE(a.hull_damage_taken, 0) AS hull_damage_taken,
      COALESCE(a.damage_before_mitigation, 0) AS damage_before_mitigation,
      a.avg_overall_mitigation_pct,
      a.avg_std_mitigation_pct,
      a.avg_iso_mitigation_pct,
      a.avg_apex_mitigation_pct,
      COALESCE(a.crit_events, 0) AS crit_events,
      COALESCE(a.crit_events, 0) / NULLIF(CAST(a.attack_events AS REAL), 0) AS crit_rate,
      COALESCE(bps.player_damage_dealt_actual, 0) AS player_damage_dealt_actual,
      COALESCE(bps.player_shield_damage_dealt, 0) AS player_shield_damage_dealt,
      COALESCE(bps.player_hull_damage_dealt, 0) AS player_hull_damage_dealt,
      COALESCE(bps.player_damage_taken_actual, 0) AS player_damage_taken_actual,
      COALESCE(bps.player_shield_damage_taken, 0) AS player_shield_damage_taken,
      COALESCE(bps.player_hull_damage_taken, 0) AS player_hull_damage_taken,
      COALESCE(bps.player_damage_taken_before_mitigation, 0) AS player_damage_taken_before_mitigation,
      COALESCE(bps.player_attacks_dealt, 0) AS player_attacks_dealt,
      COALESCE(bps.player_attacks_taken, 0) AS player_attacks_taken,
      COALESCE(bps.player_crits_dealt, 0) AS player_crits_dealt,
      COALESCE(bps.player_crits_taken, 0) AS player_crits_taken,
      COALESCE(bps.player_crits_dealt, 0) / NULLIF(CAST(bps.player_attacks_dealt AS REAL), 0) AS player_crit_rate_dealt,
      COALESCE(bps.player_hull_repaired, 0) AS player_hull_repaired,
      COALESCE(bps.player_net_hull_damage_after_repairs, 0) AS player_net_hull_damage_after_repairs,
      bps.player_avg_overall_mitigation_pct,
      bps.player_initial_hhp,
      bps.player_final_hhp,
      bps.target_initial_hhp,
      bps.target_final_hhp,
      bps.player_damage_exchange_ratio,
      bps.inferred_initiator_wins,
      COALESCE(bps.inferred_initiator_wins, pb.initiator_wins) AS analytics_initiator_wins,
      brs.total_repair,
      brs.repair_events,
      brs.repair_rounds,
      brs.avg_repair_per_round,
      brs.avg_repair_per_repair_round
    FROM stfc_parsed_battles pb
    LEFT JOIN attacks a ON a.event_id = pb.event_id
    LEFT JOIN round_counts rc ON rc.event_id = pb.event_id
    LEFT JOIN stfc_battle_repair_summary brs ON brs.event_id = pb.event_id
    LEFT JOIN stfc_battle_player_summary bps ON bps.event_id = pb.event_id;

    CREATE VIEW stfc_battle_context AS
    WITH ship_sides AS (
      SELECT
        ps.event_id,
        MAX(CASE WHEN ps.side = 'initiator' THEN ps.display_name END) AS initiator_name,
        MAX(CASE WHEN ps.side = 'initiator' THEN ps.player_id END) AS initiator_player_id,
        MAX(CASE WHEN ps.side = 'initiator' THEN ps.player_name END) AS initiator_player_name,
        MAX(CASE WHEN ps.side = 'initiator' THEN COALESCE(pbt.parsed_name_with_level, pbt.parsed_name, ps.ship_name) END) AS initiator_ship_name,
        MAX(CASE WHEN ps.side = 'initiator' THEN COALESCE(pbt.parsed_level, ps.ship_level) END) AS initiator_ship_level,
        MAX(CASE WHEN ps.side = 'initiator' THEN COALESCE(pbt.hull_id, ps.hull_id) END) AS initiator_hull_id,
        MAX(CASE WHEN ps.side = 'initiator' THEN pbt.target_family END) AS parsed_initiator_family,
        MAX(CASE WHEN ps.side = 'target' THEN ps.display_name END) AS target_name,
        MAX(CASE WHEN ps.side = 'target' THEN ps.player_id END) AS target_player_id,
        MAX(CASE WHEN ps.side = 'target' THEN ps.player_name END) AS target_player_name,
        MAX(CASE WHEN ps.side = 'target' THEN COALESCE(pbt.parsed_name_with_level, pbt.parsed_name, ps.ship_name) END) AS target_ship_name,
        MAX(CASE WHEN ps.side = 'target' THEN COALESCE(pbt.parsed_level, ps.ship_level) END) AS target_ship_level,
        MAX(CASE WHEN ps.side = 'target' THEN COALESCE(pbt.hull_id, ps.hull_id) END) AS target_hull_id,
        MAX(CASE WHEN ps.side = 'target' THEN pbt.target_family END) AS parsed_target_family
      FROM stfc_parsed_ships ps
      LEFT JOIN stfc_parsed_battle_targets pbt
        ON pbt.event_id = ps.event_id
       AND pbt.side = ps.side
       AND pbt.ship_index = ps.ship_index
      GROUP BY ps.event_id
    ),
    round_counts AS (
      SELECT
        event_id,
        COUNT(DISTINCT round_num) AS rounds,
        COUNT(DISTINCT CASE
          WHEN subround_num IS NOT NULL AND subround_num > 0
          THEN printf('%s:%s', round_num, subround_num)
        END) AS sub_rounds
      FROM stfc_parsed_events
      WHERE round_num IS NOT NULL
      GROUP BY event_id
    )
    SELECT
      pb.event_id,
      pb.battle_id,
      pb.battle_time,
      pb.initiator_id,
      pb.target_id,
      pb.initiator_wins,
      CASE
        WHEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.armada_owner_id') IS NOT NULL
          OR json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.armada_owner_id') IS NOT NULL
          OR lower(COALESCE(ss.target_name, ss.target_ship_name, '')) LIKE '%armada%' THEN 'armada'
        WHEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.is_outpost') = 1
          OR json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.is_station') = 1
          OR lower(COALESCE(ss.target_name, ss.target_ship_name, '')) LIKE '%outpost%'
          OR lower(COALESCE(ss.target_name, ss.target_ship_name, '')) LIKE '%station%' THEN 'outpost'
        WHEN ss.target_player_id GLOB 'mar_[0-9]*' THEN 'hostile'
        WHEN ss.initiator_player_id GLOB 'mar_[0-9]*' THEN 'hostile'
        WHEN ss.target_player_id GLOB 'mar[0-9]*' THEN 'hostile'
        WHEN ss.initiator_player_id GLOB 'mar[0-9]*' THEN 'hostile'
        WHEN ss.target_player_id GLOB '[a-zA-Z][a-zA-Z]*[_-][0-9]*' THEN 'hostile'
        WHEN ss.initiator_player_id GLOB '[a-zA-Z][a-zA-Z]*[_-][0-9]*' THEN 'hostile'
        WHEN ss.target_player_id IS NULL OR ss.target_player_id = '' THEN 'unknown'
        ELSE 'pvp'
      END AS battle_type,
      CASE
        WHEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.armada_owner_id') IS NOT NULL
          OR json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.armada_owner_id') IS NOT NULL
          OR lower(COALESCE(ss.target_name, ss.target_ship_name, '')) LIKE '%armada%' THEN 'armada'
        WHEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.is_outpost') = 1
          OR json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.is_station') = 1
          OR lower(COALESCE(ss.target_name, ss.target_ship_name, '')) LIKE '%outpost%'
          OR lower(COALESCE(ss.target_name, ss.target_ship_name, '')) LIKE '%station%' THEN 'outpost'
        WHEN ss.target_player_id GLOB 'mar_[0-9]*' THEN 'hostile'
        WHEN ss.initiator_player_id GLOB 'mar_[0-9]*' THEN 'hostile'
        WHEN ss.target_player_id GLOB 'mar[0-9]*' THEN 'hostile'
        WHEN ss.initiator_player_id GLOB 'mar[0-9]*' THEN 'hostile'
        WHEN ss.target_player_id GLOB '[a-zA-Z][a-zA-Z]*[_-][0-9]*' THEN 'hostile'
        WHEN ss.initiator_player_id GLOB '[a-zA-Z][a-zA-Z]*[_-][0-9]*' THEN 'hostile'
        WHEN ss.target_player_id IS NULL OR ss.target_player_id = '' THEN 'unknown'
        ELSE 'pvp'
      END AS encounter_family,
      CASE
        WHEN ss.target_player_id GLOB 'mar_[0-9]*' AND ss.parsed_target_family IS NOT NULL THEN ss.parsed_target_family
        WHEN ss.initiator_player_id GLOB 'mar_[0-9]*' AND ss.parsed_initiator_family IS NOT NULL THEN ss.parsed_initiator_family
        WHEN ss.target_player_id GLOB 'mar[0-9]*' AND ss.parsed_target_family IS NOT NULL THEN ss.parsed_target_family
        WHEN ss.initiator_player_id GLOB 'mar[0-9]*' AND ss.parsed_initiator_family IS NOT NULL THEN ss.parsed_initiator_family
        WHEN ss.parsed_target_family IS NOT NULL THEN ss.parsed_target_family
        WHEN ss.target_player_id GLOB 'mar_*' THEN 'mar_hostile'
        WHEN ss.target_player_id GLOB 'mar[0-9]*' THEN 'mar_hostile'
        WHEN ss.initiator_player_id GLOB 'mar_*' THEN 'mar_hostile'
        WHEN ss.initiator_player_id GLOB 'mar[0-9]*' THEN 'mar_hostile'
        WHEN ss.target_player_id GLOB '[a-zA-Z][a-zA-Z]*[_-][0-9]*'
        THEN lower(substr(ss.target_player_id, 1, instr(replace(ss.target_player_id, '-', '_'), '_') - 1))
        WHEN ss.initiator_player_id GLOB '[a-zA-Z][a-zA-Z]*[_-][0-9]*'
        THEN lower(substr(ss.initiator_player_id, 1, instr(replace(ss.initiator_player_id, '-', '_'), '_') - 1))
        WHEN ss.target_ship_name IS NOT NULL THEN lower(ss.target_ship_name)
        WHEN ss.target_name IS NOT NULL THEN lower(ss.target_name)
        ELSE 'unknown'
      END AS target_family,
      CASE
        WHEN (
          SELECT COUNT(*)
          FROM stfc_parsed_ships ps
          WHERE ps.event_id = pb.event_id
            AND ps.side IN ('initiator', 'target')
        ) > 1
        AND (
          SELECT COUNT(*)
          FROM stfc_parsed_ships ps
          WHERE ps.event_id = pb.event_id
            AND ps.side = 'initiator'
        ) > 1
        OR json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.armada_owner_id') IS NOT NULL
        OR json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.armada_owner_id') IS NOT NULL
        THEN 'group'
        ELSE 'solo'
      END AS solo_or_group,
      json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.node_address.system') AS initiator_system_id,
      json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.node_address.system') AS target_system_id,
      ss.initiator_name,
      ss.initiator_player_id,
      ss.initiator_player_name,
      ss.initiator_ship_name,
      ss.initiator_ship_level,
      ss.initiator_hull_id,
      ss.target_name,
      ss.target_player_id,
      ss.target_player_name,
      ss.target_ship_name,
      ss.target_ship_level,
      ss.target_hull_id,
      COALESCE(CAST(rc.rounds AS REAL), CAST(pb.rounds AS REAL)) AS rounds,
      COALESCE(CAST(rc.sub_rounds AS REAL), CAST(pb.sub_rounds AS REAL)) AS sub_rounds,
      CAST(pb.attacks AS REAL) AS attacks_reported
    FROM stfc_parsed_battles pb
    LEFT JOIN stfc_events e ON e.id = pb.event_id
    LEFT JOIN round_counts rc ON rc.event_id = pb.event_id
    LEFT JOIN ship_sides ss ON ss.event_id = pb.event_id;

    CREATE VIEW stfc_ship_build_snapshot AS
    SELECT
      s.event_id,
      s.battle_id,
      s.battle_time,
      s.ship_id,
      s.side,
      s.display_name,
      s.player_id,
      s.player_name,
      s.ship_name,
      s.ship_level,
      s.hull_id,
      s.initial_hhp,
      s.final_hhp,
      s.max_hhp,
      s.initial_shp,
      s.final_shp,
      s.max_shp,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.fleet_grade')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.fleet_grade')
      END AS fleet_grade,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.offense_rating')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.offense_rating')
      END AS offense_rating,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.defense_rating')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.defense_rating')
      END AS defense_rating,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.health_rating')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.health_rating')
      END AS health_rating,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.officer_rating')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.officer_rating')
      END AS officer_rating,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.deflector_rating')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.deflector_rating')
      END AS deflector_rating,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.forbidden_tech_rating')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.forbidden_tech_rating')
      END AS forbidden_tech_rating,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.attributes."-7"')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.attributes."-7"')
      END AS raw_ship_grade_attr,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.attributes."-8"')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.attributes."-8"')
      END AS raw_offense_attr,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.attributes."-9"')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.attributes."-9"')
      END AS raw_defense_attr,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.attributes."-10"')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.attributes."-10"')
      END AS raw_health_attr,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.attributes."-13"')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.attributes."-13"')
      END AS raw_forbidden_tech_attr,
      CASE s.side
        WHEN 'initiator' THEN json_extract(e.raw_json, '$.journal.initiator_fleet_data.deployed_fleet.active_buffs')
        WHEN 'target' THEN json_extract(e.raw_json, '$.journal.target_fleet_data.deployed_fleet.active_buffs')
      END AS active_buffs_json,
      s.attacks_dealt,
      s.attacks_taken,
      s.damage_dealt_actual,
      s.damage_dealt_before_mitigation,
      s.damage_taken_actual,
      s.damage_taken_before_mitigation,
      s.shield_damage_taken,
      s.hull_damage_taken,
      s.std_damage_mitigated,
      s.iso_damage_mitigated,
      s.apex_damage_mitigated,
      s.avg_std_mitigation_pct,
      s.avg_iso_mitigation_pct,
      s.avg_apex_mitigation_pct,
      s.avg_overall_mitigation_pct,
      s.crits_dealt,
      s.crits_taken,
      s.repair_events,
      s.repair_rounds,
      s.hull_repaired,
      s.net_hull_damage_after_repairs,
      s.damage_dealt_actual / NULLIF(CAST(s.attacks_dealt AS REAL), 0) AS damage_dealt_per_attack,
      s.damage_taken_actual / NULLIF(CAST(s.attacks_taken AS REAL), 0) AS damage_taken_per_attack,
      s.crits_dealt / NULLIF(CAST(s.attacks_dealt AS REAL), 0) AS crit_rate_dealt,
      s.crits_taken / NULLIF(CAST(s.attacks_taken AS REAL), 0) AS crit_rate_taken
    FROM stfc_ship_battle_summary s
    LEFT JOIN stfc_events e ON e.id = s.event_id;

    CREATE VIEW stfc_latest_player_profile AS
    SELECT p.*
    FROM stfc_player_profile_snapshots p
    WHERE p.captured_at = (
      SELECT MAX(p2.captured_at)
      FROM stfc_player_profile_snapshots p2
      WHERE COALESCE(p2.player_id, '') = COALESCE(p.player_id, '')
        AND lower(COALESCE(p2.player_name, '')) = lower(COALESCE(p.player_name, ''))
    );

    CREATE VIEW stfc_latest_player_ship_snapshot AS
    SELECT s.*
    FROM stfc_player_ship_snapshots s
    WHERE s.captured_at = (
      SELECT MAX(s2.captured_at)
      FROM stfc_player_ship_snapshots s2
      WHERE COALESCE(s2.player_id, '') = COALESCE(s.player_id, '')
        AND lower(COALESCE(s2.player_name, '')) = lower(COALESCE(s.player_name, ''))
        AND lower(COALESCE(s2.ship_name, '')) = lower(COALESCE(s.ship_name, ''))
        AND COALESCE(s2.hull_id, '') = COALESCE(s.hull_id, '')
    );

    CREATE VIEW stfc_latest_player_officer_snapshot AS
    SELECT o.*
    FROM stfc_player_officer_snapshots o
    WHERE o.captured_at = (
      SELECT MAX(o2.captured_at)
      FROM stfc_player_officer_snapshots o2
      WHERE COALESCE(o2.player_id, '') = COALESCE(o.player_id, '')
        AND lower(COALESCE(o2.player_name, '')) = lower(COALESCE(o.player_name, ''))
        AND lower(o2.officer_name) = lower(o.officer_name)
    );

    CREATE VIEW stfc_latest_player_modifier_snapshot AS
    SELECT m.*
    FROM stfc_player_modifier_snapshots m
    WHERE m.captured_at = (
      SELECT MAX(m2.captured_at)
      FROM stfc_player_modifier_snapshots m2
      WHERE m2.snapshot_id = m.snapshot_id
        AND m2.modifier_key = m.modifier_key
    );

    CREATE VIEW stfc_battle_prediction_context AS
    SELECT
      s.event_id,
      s.battle_id,
      s.battle_time,
      s.ship_id,
      s.side,
      s.player_id,
      s.player_name,
      s.ship_name,
      s.ship_level AS observed_ship_level,
      s.hull_id,
      s.fleet_grade AS observed_fleet_grade,
      s.offense_rating,
      s.defense_rating,
      s.health_rating,
      s.officer_rating,
      s.deflector_rating,
      s.forbidden_tech_rating,
      COALESCE(bc.snapshot_id, ship_snapshot.snapshot_id, profile.snapshot_id) AS snapshot_id,
      profile.ops_level,
      profile.player_level,
      profile.power AS player_power,
      profile.source AS profile_source,
      profile.confidence AS profile_confidence,
      ship_snapshot.ship_level AS snapshot_ship_level,
      ship_snapshot.tier AS snapshot_ship_tier,
      ship_snapshot.strength AS snapshot_ship_strength,
      ship_snapshot.components_json,
      ship_snapshot.refits_json,
      ship_snapshot.forbidden_tech_json,
      ship_snapshot.chaos_tech_json,
      ship_snapshot.projectile_json,
      ship_snapshot.artifacts_json,
      ship_snapshot.research_modifiers_json,
      CASE
        WHEN profile.captured_at IS NOT NULL AND s.battle_time IS NOT NULL
        THEN ABS(julianday(s.battle_time) - julianday(profile.captured_at))
        ELSE NULL
      END AS profile_snapshot_age_days,
      bc.context_source AS explicit_context_source,
      bc.notes AS explicit_context_notes
    FROM stfc_ship_build_snapshot s
    LEFT JOIN stfc_battle_build_context bc
      ON bc.event_id = s.event_id
     AND CAST(bc.ship_id AS TEXT) = CAST(s.ship_id AS TEXT)
     AND COALESCE(bc.side, '') = COALESCE(s.side, '')
    LEFT JOIN stfc_latest_player_profile profile
      ON (
        COALESCE(profile.player_id, '') != '' AND COALESCE(profile.player_id, '') = COALESCE(s.player_id, '')
      )
      OR (
        COALESCE(profile.player_id, '') = ''
        AND lower(COALESCE(profile.player_name, '')) = lower(COALESCE(s.player_name, s.display_name, ''))
      )
    LEFT JOIN stfc_latest_player_ship_snapshot ship_snapshot
      ON COALESCE(ship_snapshot.snapshot_id, '') = COALESCE(profile.snapshot_id, '')
     AND (
        lower(COALESCE(ship_snapshot.ship_name, '')) = lower(COALESCE(s.ship_name, ''))
        OR COALESCE(ship_snapshot.hull_id, '') = COALESCE(CAST(s.hull_id AS TEXT), '')
     );

    CREATE VIEW stfc_prediction_confidence AS
    SELECT
      pc.*,
      CASE
        WHEN pc.snapshot_id IS NOT NULL
         AND pc.snapshot_ship_tier IS NOT NULL
         AND COALESCE(pc.profile_snapshot_age_days, 9999) <= 14 THEN 'high'
        WHEN pc.snapshot_id IS NOT NULL
         AND COALESCE(pc.profile_snapshot_age_days, 9999) <= 45 THEN 'medium'
        WHEN pc.snapshot_id IS NOT NULL THEN 'low'
        ELSE 'battle_log_only'
      END AS prediction_confidence,
      CASE
        WHEN pc.snapshot_id IS NOT NULL
         AND pc.snapshot_ship_tier IS NOT NULL
         AND COALESCE(pc.profile_snapshot_age_days, 9999) <= 14
          THEN 'Recent profile and ship snapshot are available; compare against observed battle results.'
        WHEN pc.snapshot_id IS NOT NULL
         AND COALESCE(pc.profile_snapshot_age_days, 9999) <= 45
          THEN 'Player profile snapshot exists, but ship or modifier detail may be incomplete.'
        WHEN pc.snapshot_id IS NOT NULL
          THEN 'Profile data exists but may be stale; use observed battle data as stronger evidence.'
        ELSE 'Only battle-log evidence is available; recommendations should be observed-result based, not full simulation.'
      END AS confidence_reason
    FROM stfc_battle_prediction_context pc;

    CREATE VIEW stfc_crew_setup_summary AS
    SELECT
      po.event_id,
      pb.battle_id,
      pb.battle_time,
      CAST(po.ship_id AS TEXT) AS ship_id,
      po.side,
      po.player_id,
      MAX(ps.display_name) AS display_name,
      MAX(ps.player_name) AS player_name,
      MAX(ps.ship_name) AS ship_name,
      MAX(ps.ship_level) AS ship_level,
      MAX(ps.hull_id) AS hull_id,
      MAX(CASE WHEN po.is_captain = 1 THEN po.officer_id END) AS captain_id,
      MAX(CASE WHEN po.is_captain = 1 THEN po.officer_name END) AS captain_name,
      GROUP_CONCAT(CASE WHEN po.is_bridge = 1 THEN po.officer_name END, ' | ') AS bridge_crew,
      GROUP_CONCAT(CASE WHEN COALESCE(po.is_bridge, 0) = 0 THEN po.officer_name END, ' | ') AS below_deck_crew,
      COUNT(*) AS officer_count,
      SUM(CASE WHEN po.is_bridge = 1 THEN 1 ELSE 0 END) AS bridge_count,
      SUM(CASE WHEN COALESCE(po.is_bridge, 0) = 0 THEN 1 ELSE 0 END) AS below_deck_count
    FROM stfc_parsed_officers po
    JOIN stfc_parsed_battles pb ON pb.event_id = po.event_id
    LEFT JOIN stfc_parsed_ships ps
      ON ps.event_id = po.event_id
     AND CAST(ps.ship_id AS TEXT) = CAST(po.ship_id AS TEXT)
     AND ps.side = po.side
    GROUP BY po.event_id, pb.battle_id, pb.battle_time, CAST(po.ship_id AS TEXT), po.side, po.player_id;

    CREATE VIEW stfc_comparable_battles AS
    WITH paired AS (
      SELECT
        mine.*,
        opp.display_name AS opponent_name,
        opp.player_id AS opponent_player_id,
        opp.ship_name AS opponent_ship_name,
        opp.ship_level AS opponent_ship_level,
        opp.hull_id AS opponent_hull_id,
        opp.fleet_grade AS opponent_fleet_grade,
        opp.initial_hhp AS opponent_initial_hhp,
        opp.final_hhp AS opponent_final_hhp,
        opp.max_hhp AS opponent_max_hhp
      FROM stfc_ship_build_snapshot mine
      LEFT JOIN stfc_ship_build_snapshot opp
        ON opp.event_id = mine.event_id
       AND COALESCE(opp.side, '') != COALESCE(mine.side, '')
    )
    SELECT
      p.*,
      c.battle_type AS encounter_type,
      c.battle_type,
      c.encounter_family,
      c.target_family,
      c.solo_or_group,
      c.rounds,
      c.sub_rounds,
      cs.captain_name,
      cs.bridge_crew,
      cs.below_deck_crew,
      COALESCE(c.encounter_family, c.battle_type, 'unknown') || '|' ||
        LOWER(COALESCE(p.ship_name, p.hull_id, 'unknown')) || '|L' || COALESCE(p.ship_level, -1) ||
        '|G' || COALESCE(p.fleet_grade, -1) || '|VS|' ||
        COALESCE(c.target_family, LOWER(COALESCE(p.opponent_ship_name, p.opponent_name, p.opponent_hull_id, 'unknown'))) ||
        '|L' || COALESCE(p.opponent_ship_level, -1) || '|' || COALESCE(c.solo_or_group, 'solo') AS comparison_key,
      CASE
        WHEN p.damage_taken_actual > 0 THEN p.damage_dealt_actual / p.damage_taken_actual
        ELSE NULL
      END AS damage_exchange_ratio,
      p.hull_repaired / NULLIF(CAST(c.rounds AS REAL), 0) AS hull_repair_per_round,
      p.damage_dealt_actual / NULLIF(CAST(c.rounds AS REAL), 0) AS damage_dealt_per_round,
      p.damage_taken_actual / NULLIF(CAST(c.rounds AS REAL), 0) AS damage_taken_per_round,
      CASE
        WHEN c.rounds IS NULL OR c.rounds <= 0 THEN 'bad'
        WHEN p.ship_name IS NULL OR COALESCE(cs.bridge_count, 0) < 3 THEN 'bad'
        WHEN p.damage_dealt_actual IS NULL AND p.damage_taken_actual IS NULL THEN 'partial'
        ELSE 'good'
      END AS quality_bucket,
      100
        - CASE WHEN c.rounds IS NULL OR c.rounds <= 0 THEN 35 ELSE 0 END
        - CASE WHEN p.ship_name IS NULL THEN 25 ELSE 0 END
        - CASE WHEN COALESCE(cs.bridge_count, 0) < 3 THEN 25 ELSE 0 END
        - CASE WHEN p.damage_dealt_actual IS NULL AND p.damage_taken_actual IS NULL THEN 15 ELSE 0 END
        AS quality_score,
      CASE WHEN c.rounds IS NULL OR c.rounds <= 0 THEN 'missing_rounds; ' ELSE '' END ||
        CASE WHEN p.ship_name IS NULL THEN 'missing_ship; ' ELSE '' END ||
        CASE WHEN COALESCE(cs.bridge_count, 0) < 3 THEN 'incomplete_bridge; ' ELSE '' END ||
        CASE WHEN p.damage_dealt_actual IS NULL AND p.damage_taken_actual IS NULL THEN 'missing_damage; ' ELSE '' END
        AS quality_warnings
    FROM paired p
    LEFT JOIN stfc_battle_context c ON c.event_id = p.event_id
    LEFT JOIN stfc_crew_setup_summary cs
      ON cs.event_id = p.event_id
     AND cs.ship_id = p.ship_id
     AND cs.side = p.side;

    CREATE VIEW stfc_positional_crew_loadouts AS
    WITH crew_slots AS (
      SELECT
        event_id,
        CAST(ship_id AS TEXT) AS ship_id,
        side,
        player_id,
        MAX(CASE WHEN slot_index = 1 THEN officer_id END) AS captain_id,
        MAX(CASE WHEN slot_index = 1 THEN officer_name END) AS captain_name,
        MAX(CASE WHEN slot_index = 2 THEN officer_id END) AS bridge_left_id,
        MAX(CASE WHEN slot_index = 2 THEN officer_name END) AS bridge_left_name,
        MAX(CASE WHEN slot_index = 3 THEN officer_id END) AS bridge_right_id,
        MAX(CASE WHEN slot_index = 3 THEN officer_name END) AS bridge_right_name,
        MAX(CASE WHEN slot_index = 4 THEN officer_id END) AS below_deck_1_id,
        MAX(CASE WHEN slot_index = 4 THEN officer_name END) AS below_deck_1_name,
        MAX(CASE WHEN slot_index = 5 THEN officer_id END) AS below_deck_2_id,
        MAX(CASE WHEN slot_index = 5 THEN officer_name END) AS below_deck_2_name,
        MAX(CASE WHEN slot_index = 6 THEN officer_id END) AS below_deck_3_id,
        MAX(CASE WHEN slot_index = 6 THEN officer_name END) AS below_deck_3_name,
        MAX(CASE WHEN slot_index = 7 THEN officer_id END) AS below_deck_4_id,
        MAX(CASE WHEN slot_index = 7 THEN officer_name END) AS below_deck_4_name,
        MAX(CASE WHEN slot_index = 8 THEN officer_id END) AS below_deck_5_id,
        MAX(CASE WHEN slot_index = 8 THEN officer_name END) AS below_deck_5_name,
        MAX(CASE WHEN slot_index = 9 THEN officer_id END) AS below_deck_6_id,
        MAX(CASE WHEN slot_index = 9 THEN officer_name END) AS below_deck_6_name,
        MAX(CASE WHEN slot_index = 10 THEN officer_id END) AS below_deck_7_id,
        MAX(CASE WHEN slot_index = 10 THEN officer_name END) AS below_deck_7_name,
        COUNT(*) AS crew_slot_count
      FROM stfc_parsed_officers
      GROUP BY event_id, CAST(ship_id AS TEXT), side, player_id
    )
    SELECT
      cb.*,
      COALESCE(cb.encounter_family, cb.battle_type, 'unknown') || '|' ||
        LOWER(COALESCE(cb.ship_name, CAST(cb.hull_id AS TEXT), 'unknown')) ||
        '|L' || COALESCE(cb.ship_level, -1) ||
        '|G' || COALESCE(cb.fleet_grade, -1) ||
        '|VS|' || COALESCE(cb.target_family, LOWER(COALESCE(cb.opponent_ship_name, cb.opponent_name, 'unknown'))) ||
        '|L' || COALESCE(cb.opponent_ship_level, -1) ||
        '|' || COALESCE(cb.solo_or_group, 'solo') AS comparison_key,
      NULL AS net_hull_damage_after_repairs,
      cs.captain_id,
      cs.captain_name AS slot_captain_name,
      cs.bridge_left_id,
      cs.bridge_left_name,
      cs.bridge_right_id,
      cs.bridge_right_name,
      cs.below_deck_1_id,
      cs.below_deck_1_name,
      cs.below_deck_2_id,
      cs.below_deck_2_name,
      cs.below_deck_3_id,
      cs.below_deck_3_name,
      cs.below_deck_4_id,
      cs.below_deck_4_name,
      cs.below_deck_5_id,
      cs.below_deck_5_name,
      cs.below_deck_6_id,
      cs.below_deck_6_name,
      cs.below_deck_7_id,
      cs.below_deck_7_name,
      cs.crew_slot_count,
      COALESCE(CAST(cs.captain_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.bridge_left_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.bridge_right_id AS TEXT), '') AS bridge_signature,
      COALESCE(CAST(cs.below_deck_1_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_2_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_3_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_4_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_5_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_6_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_7_id AS TEXT), '') AS below_deck_signature,
      COALESCE(CAST(cs.captain_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.bridge_left_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.bridge_right_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_1_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_2_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_3_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_4_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_5_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_6_id AS TEXT), '') || '|' ||
        COALESCE(CAST(cs.below_deck_7_id AS TEXT), '') AS crew_signature,
      CASE
        WHEN cb.rounds IS NULL OR cb.rounds <= 0 THEN 'bad'
        WHEN cb.ship_name IS NULL OR cs.crew_slot_count < 3 THEN 'bad'
        WHEN cb.damage_dealt_per_round IS NULL AND cb.damage_taken_per_round IS NULL THEN 'partial'
        ELSE 'good'
      END AS quality_bucket,
      100
        - CASE WHEN cb.rounds IS NULL OR cb.rounds <= 0 THEN 35 ELSE 0 END
        - CASE WHEN cb.ship_name IS NULL THEN 25 ELSE 0 END
        - CASE WHEN cs.crew_slot_count < 3 THEN 25 ELSE 0 END
        - CASE WHEN cb.damage_dealt_per_round IS NULL AND cb.damage_taken_per_round IS NULL THEN 15 ELSE 0 END
        AS quality_score,
      CASE WHEN cb.rounds IS NULL OR cb.rounds <= 0 THEN 'missing_rounds; ' ELSE '' END ||
        CASE WHEN cb.ship_name IS NULL THEN 'missing_ship; ' ELSE '' END ||
        CASE WHEN cs.crew_slot_count < 3 THEN 'incomplete_bridge; ' ELSE '' END ||
        CASE WHEN cb.damage_dealt_per_round IS NULL AND cb.damage_taken_per_round IS NULL THEN 'missing_damage; ' ELSE '' END
        AS quality_warnings
    FROM stfc_recent_ship_builds cb
    JOIN crew_slots cs
      ON cs.event_id = cb.event_id
     AND cs.ship_id = CAST(cb.ship_id AS TEXT)
     AND cs.side = cb.side;

    CREATE VIEW stfc_observed_crew_performance AS
    SELECT
      comparison_key,
      battle_type,
      encounter_family,
      target_family,
      solo_or_group,
      ship_name,
      ship_level,
      fleet_grade,
      opponent_name,
      opponent_ship_name,
      opponent_ship_level,
      captain_name,
      bridge_crew,
      below_deck_crew,
      COUNT(*) AS sample_size,
      COUNT(DISTINCT player_id) AS player_count,
      MIN(battle_time) AS first_seen,
      MAX(battle_time) AS last_seen,
      AVG(rounds) AS avg_rounds,
      AVG(attacks_dealt) AS avg_attacks_dealt,
      AVG(damage_dealt_actual) AS avg_damage_dealt,
      AVG(damage_taken_actual) AS avg_damage_taken,
      AVG(damage_dealt_per_round) AS avg_damage_dealt_per_round,
      AVG(damage_taken_per_round) AS avg_damage_taken_per_round,
      AVG(damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
      AVG(damage_taken_per_attack) AS avg_damage_taken_per_attack,
      AVG(damage_exchange_ratio) AS avg_damage_exchange_ratio,
      AVG(avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
      AVG(avg_std_mitigation_pct) AS avg_std_mitigation_pct,
      AVG(avg_iso_mitigation_pct) AS avg_iso_mitigation_pct,
      AVG(avg_apex_mitigation_pct) AS avg_apex_mitigation_pct,
      AVG(crit_rate_dealt) AS avg_crit_rate_dealt,
      AVG(crit_rate_taken) AS avg_crit_rate_taken,
      AVG(hull_repair_per_round) AS avg_hull_repair_per_round,
      AVG(net_hull_damage_after_repairs) AS avg_net_hull_damage_after_repairs,
      AVG(quality_score) AS quality_score,
      AVG(quality_score) AS avg_quality_score,
      SUM(CASE WHEN quality_bucket = 'good' THEN 1 ELSE 0 END) AS good_samples,
      SUM(CASE WHEN quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) AS usable_samples,
      CASE
        WHEN SUM(CASE WHEN quality_bucket = 'good' THEN 1 ELSE 0 END) > 0 THEN 'good'
        WHEN SUM(CASE WHEN quality_bucket = 'partial' THEN 1 ELSE 0 END) > 0 THEN 'partial'
        ELSE 'bad'
      END AS quality_bucket
    FROM stfc_comparable_battles
    WHERE quality_bucket IN ('good', 'partial')
    GROUP BY
      comparison_key,
      battle_type,
      encounter_family,
      target_family,
      solo_or_group,
      ship_name,
      ship_level,
      fleet_grade,
      opponent_name,
      opponent_ship_name,
      opponent_ship_level,
      captain_name,
      bridge_crew,
      below_deck_crew;

    CREATE VIEW powerbi_crew_results_by_encounter AS
    SELECT
      ocp.comparison_key,
      ocp.battle_type AS encounter_type,
      ocp.battle_type,
      ocp.encounter_family,
      ocp.target_family,
      ocp.solo_or_group,
      ocp.ship_name,
      ocp.ship_level,
      ocp.fleet_grade,
      ocp.opponent_name,
      ocp.opponent_ship_name,
      ocp.opponent_ship_level,
      ocp.captain_name AS captain,
      ocp.bridge_crew AS bridge_officers,
      ocp.below_deck_crew AS below_deck_officers,
      ocp.sample_size AS battles,
      ocp.player_count,
      ocp.first_seen,
      ocp.last_seen,
      ocp.avg_rounds,
      ocp.avg_attacks_dealt,
      ocp.avg_damage_dealt,
      ocp.avg_damage_taken,
      ocp.avg_damage_dealt_per_round,
      ocp.avg_damage_taken_per_round,
      ocp.avg_damage_dealt_per_attack,
      ocp.avg_damage_taken_per_attack,
      ocp.avg_damage_exchange_ratio,
      ocp.avg_overall_mitigation_pct,
      ocp.avg_std_mitigation_pct,
      ocp.avg_iso_mitigation_pct,
      ocp.avg_apex_mitigation_pct,
      ocp.avg_crit_rate_dealt,
      ocp.avg_crit_rate_taken,
      ocp.avg_hull_repair_per_round,
      ocp.avg_net_hull_damage_after_repairs,
      ess.avg_encounter_score,
      ess.score_basis
    FROM stfc_observed_crew_performance ocp
    LEFT JOIN stfc_encounter_score_summary ess
      ON ess.comparison_key = ocp.comparison_key
     AND COALESCE(ess.captain_name, '') = COALESCE(ocp.captain_name, '')
     AND COALESCE(ess.bridge_crew, '') = COALESCE(ocp.bridge_crew, '');

    CREATE VIEW powerbi_battle_facts AS
    SELECT
      s.cache_key,
      s.event_id,
      s.battle_id,
      s.battle_time,
      substr(s.battle_time, 1, 10) AS battle_date,
      substr(s.battle_time, 12, 8) AS battle_time_of_day,
      s.side,
      s.player_id,
      COALESCE(s.player_name, s.display_name) AS player_name,
      s.display_name,
      s.ship_id,
      s.ship_name,
      s.ship_level,
      s.hull_id,
      s.fleet_grade,
      s.offense_rating,
      s.defense_rating,
      s.health_rating,
      s.officer_rating,
      s.deflector_rating,
      s.forbidden_tech_rating,
      s.battle_type AS encounter_type,
      s.battle_type,
      s.encounter_family,
      s.target_family,
      s.solo_or_group,
      s.opponent_name,
      s.opponent_ship_name,
      s.opponent_ship_level AS target_level,
      s.opponent_ship_level,
      s.captain_name AS captain,
      s.bridge_crew AS bridge_officers,
      s.below_deck_crew AS below_deck_officers,
      s.rounds,
      s.attacks_dealt,
      s.attacks_taken,
      s.damage_dealt_per_round,
      s.damage_taken_per_round,
      s.damage_exchange_ratio,
      s.avg_overall_mitigation_pct AS mitigation_pct,
      s.crit_rate_dealt AS crit_rate,
      s.hull_repair_per_round,
      own.initial_hhp AS ship_initial_hhp,
      own.final_hhp AS ship_final_hhp,
      own.max_hhp AS ship_max_hhp,
      own.initial_shp AS ship_initial_shp,
      own.final_shp AS ship_final_shp,
      own.max_shp AS ship_max_shp,
      opp.initial_hhp AS opponent_initial_hhp,
      opp.final_hhp AS opponent_final_hhp,
      opp.max_hhp AS opponent_max_hhp,
      opp.initial_shp AS opponent_initial_shp,
      opp.final_shp AS opponent_final_shp,
      opp.max_shp AS opponent_max_shp,
      bc.initiator_wins AS raw_initiator_wins,
      CASE
        WHEN own.final_hhp IS NOT NULL AND opp.final_hhp IS NOT NULL
        THEN CASE WHEN own.final_hhp > 0 AND opp.final_hhp <= 0 THEN 1 ELSE 0 END
        WHEN own.final_hhp IS NOT NULL
        THEN CASE WHEN own.final_hhp > 0 THEN 1 ELSE 0 END
        ELSE NULL
      END AS side_won,
      CASE
        WHEN own.final_hhp IS NOT NULL AND opp.final_hhp IS NOT NULL AND own.final_hhp > 0 AND opp.final_hhp <= 0 THEN 'win'
        WHEN own.final_hhp IS NOT NULL AND own.final_hhp <= 0 THEN 'loss'
        WHEN opp.final_hhp IS NOT NULL AND opp.final_hhp <= 0 THEN 'win'
        ELSE 'loss'
      END AS outcome,
      CASE
        WHEN s.rounds IS NULL OR s.rounds <= 0 THEN 'missing_rounds'
        WHEN s.captain_name IS NULL AND s.bridge_crew IS NULL THEN 'missing_crew'
        WHEN s.ship_name IS NULL THEN 'missing_ship'
        WHEN s.damage_dealt_per_round IS NULL AND s.damage_taken_per_round IS NULL THEN 'missing_damage'
        ELSE 'usable'
      END AS evidence_quality,
      CASE
        WHEN s.rounds IS NULL OR s.rounds <= 0 THEN 0
        WHEN s.captain_name IS NULL AND s.bridge_crew IS NULL THEN 0
        WHEN s.ship_name IS NULL THEN 0
        ELSE 1
      END AS is_usable_evidence,
      s.ship_name
        || '|L' || COALESCE(CAST(s.ship_level AS TEXT), '?')
        || '|G' || COALESCE(CAST(s.fleet_grade AS TEXT), '?')
        || '|' || COALESCE(s.battle_type, 'unknown')
        || '|' || COALESCE(s.target_family, 'unknown')
        || '|TL' || COALESCE(CAST(s.opponent_ship_level AS TEXT), '?') AS comparison_key,
      1 AS battle_side_count,
      s.updated_at
    FROM stfc_recent_ship_builds s
    LEFT JOIN stfc_battle_context bc
      ON bc.event_id = s.event_id
    LEFT JOIN stfc_parsed_ships own
      ON own.event_id = s.event_id
     AND own.side = s.side
     AND CAST(own.ship_id AS TEXT) = CAST(s.ship_id AS TEXT)
    LEFT JOIN stfc_parsed_ships opp
      ON opp.event_id = s.event_id
     AND opp.side = CASE WHEN s.side = 'initiator' THEN 'target' ELSE 'initiator' END;

    CREATE VIEW stfc_officer_observed_impact AS
    SELECT
      cb.comparison_key,
      cb.battle_type,
      cb.encounter_family,
      cb.target_family,
      cb.solo_or_group,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.opponent_name,
      cb.opponent_ship_name,
      cb.opponent_ship_level,
      po.officer_id,
      po.officer_name,
      CASE
        WHEN po.is_captain = 1 THEN 'captain'
        WHEN po.is_bridge = 1 THEN 'bridge'
        ELSE 'below_deck'
      END AS officer_role,
      COUNT(*) AS sample_size,
      COUNT(DISTINCT cb.player_id) AS player_count,
      AVG(cb.rounds) AS avg_rounds,
      AVG(cb.damage_dealt_actual) AS avg_damage_dealt,
      AVG(cb.damage_taken_actual) AS avg_damage_taken,
      AVG(cb.damage_dealt_per_round) AS avg_damage_dealt_per_round,
      AVG(cb.damage_taken_per_round) AS avg_damage_taken_per_round,
      AVG(cb.damage_exchange_ratio) AS avg_damage_exchange_ratio,
      AVG(cb.avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
      AVG(cb.crit_rate_dealt) AS avg_crit_rate_dealt,
      AVG(cb.hull_repair_per_round) AS avg_hull_repair_per_round,
      AVG(COALESCE(ots.trigger_count, 0)) AS avg_trigger_count
    FROM stfc_comparable_battles cb
    JOIN stfc_parsed_officers po
      ON po.event_id = cb.event_id
     AND CAST(po.ship_id AS TEXT) = cb.ship_id
     AND po.side = cb.side
    LEFT JOIN stfc_officer_trigger_summary ots
      ON ots.event_id = cb.event_id
     AND ots.ship_id = cb.ship_id
     AND ots.officer_id = po.officer_id
    GROUP BY
      cb.comparison_key,
      cb.battle_type,
      cb.encounter_family,
      cb.target_family,
      cb.solo_or_group,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.opponent_name,
      cb.opponent_ship_name,
      cb.opponent_ship_level,
      po.officer_id,
      po.officer_name,
      officer_role;

    CREATE VIEW stfc_build_difference_summary AS
    WITH cohort AS (
      SELECT
        *,
        COUNT(*) OVER (PARTITION BY comparison_key) AS comparable_sample_size,
        AVG(offense_rating) OVER (PARTITION BY comparison_key) AS cohort_avg_offense_rating,
        AVG(defense_rating) OVER (PARTITION BY comparison_key) AS cohort_avg_defense_rating,
        AVG(health_rating) OVER (PARTITION BY comparison_key) AS cohort_avg_health_rating,
        AVG(officer_rating) OVER (PARTITION BY comparison_key) AS cohort_avg_officer_rating,
        AVG(deflector_rating) OVER (PARTITION BY comparison_key) AS cohort_avg_deflector_rating,
        AVG(forbidden_tech_rating) OVER (PARTITION BY comparison_key) AS cohort_avg_forbidden_tech_rating,
        AVG(damage_dealt_per_round) OVER (PARTITION BY comparison_key) AS cohort_avg_damage_dealt_per_round,
        AVG(damage_taken_per_round) OVER (PARTITION BY comparison_key) AS cohort_avg_damage_taken_per_round,
        AVG(damage_exchange_ratio) OVER (PARTITION BY comparison_key) AS cohort_avg_damage_exchange_ratio,
        AVG(avg_overall_mitigation_pct) OVER (PARTITION BY comparison_key) AS cohort_avg_overall_mitigation_pct,
        AVG(crit_rate_dealt) OVER (PARTITION BY comparison_key) AS cohort_avg_crit_rate_dealt,
        AVG(hull_repair_per_round) OVER (PARTITION BY comparison_key) AS cohort_avg_hull_repair_per_round
      FROM stfc_comparable_battles
    )
    SELECT
      *,
      offense_rating - cohort_avg_offense_rating AS offense_rating_delta,
      defense_rating - cohort_avg_defense_rating AS defense_rating_delta,
      health_rating - cohort_avg_health_rating AS health_rating_delta,
      officer_rating - cohort_avg_officer_rating AS officer_rating_delta,
      deflector_rating - cohort_avg_deflector_rating AS deflector_rating_delta,
      forbidden_tech_rating - cohort_avg_forbidden_tech_rating AS forbidden_tech_rating_delta,
      damage_dealt_per_round - cohort_avg_damage_dealt_per_round AS damage_dealt_per_round_delta,
      damage_taken_per_round - cohort_avg_damage_taken_per_round AS damage_taken_per_round_delta,
      damage_exchange_ratio - cohort_avg_damage_exchange_ratio AS damage_exchange_ratio_delta,
      avg_overall_mitigation_pct - cohort_avg_overall_mitigation_pct AS overall_mitigation_pct_delta,
      crit_rate_dealt - cohort_avg_crit_rate_dealt AS crit_rate_dealt_delta,
      hull_repair_per_round - cohort_avg_hull_repair_per_round AS hull_repair_per_round_delta
    FROM cohort;

    CREATE VIEW stfc_encounter_scored_battles AS
    SELECT
      cb.*,
      CASE
        WHEN battle_type = 'hostile' THEN
          COALESCE(damage_dealt_per_attack, 0) / 1000000.0
          + COALESCE(damage_exchange_ratio, 0) * 10.0
          + COALESCE(crit_rate_dealt, 0) * 100.0
          + COALESCE(avg_iso_mitigation_pct, 0) * 25.0
          + COALESCE(hull_repair_per_round, 0) / 1000000.0
          - COALESCE(damage_taken_per_round, 0) / 1000000.0
        WHEN battle_type = 'armada' THEN
          COALESCE(damage_dealt_actual, 0) / 1000000000.0
          + COALESCE(attacks_dealt, 0) * 2.0
          + COALESCE(avg_overall_mitigation_pct, 0) * 100.0
          + COALESCE(hull_repair_per_round, 0) / 1000000.0
          - COALESCE(net_hull_damage_after_repairs, 0) / 1000000000.0
        WHEN battle_type = 'pvp' THEN
          COALESCE(damage_exchange_ratio, 0) * 250.0
          + COALESCE(damage_dealt_per_round, 0) / 1000000000.0
          + COALESCE(avg_overall_mitigation_pct, 0) * 150.0
          + COALESCE(avg_apex_mitigation_pct, 0) * 75.0
          + COALESCE(avg_iso_mitigation_pct, 0) * 50.0
          + COALESCE(crit_rate_dealt, 0) * 75.0
          - COALESCE(crit_rate_taken, 0) * 75.0
          - COALESCE(net_hull_damage_after_repairs, 0) / 1000000000.0
        WHEN battle_type = 'outpost' THEN
          COALESCE(avg_overall_mitigation_pct, 0) * 100.0
          + COALESCE(hull_repair_per_round, 0) / 1000000.0
          + COALESCE(damage_dealt_per_round, 0) / 1000000.0
          - COALESCE(damage_taken_per_round, 0) / 1000000.0
        ELSE
          COALESCE(damage_exchange_ratio, 0) * 10.0
          + COALESCE(damage_dealt_per_round, 0) / 1000000.0
          - COALESCE(damage_taken_per_round, 0) / 1000000.0
      END AS encounter_score,
      CASE battle_type
        WHEN 'hostile' THEN 'kill speed + hull efficiency + damage per attack + crit/ISO performance'
        WHEN 'armada' THEN 'fleet contribution + survival + mitigation + repair sustain'
        WHEN 'pvp' THEN 'damage trade + survival cost + mitigation/APEX + crit pressure'
        WHEN 'outpost' THEN 'survival + shield/hull burn + platform handling + repair efficiency'
        ELSE 'generic damage exchange and efficiency score'
      END AS score_basis
    FROM stfc_comparable_battles cb;

    CREATE VIEW stfc_encounter_score_summary AS
    SELECT
      comparison_key,
      encounter_family,
      battle_type,
      target_family,
      solo_or_group,
      ship_name,
      ship_level,
      fleet_grade,
      opponent_name,
      opponent_ship_name,
      opponent_ship_level,
      captain_name,
      bridge_crew,
      score_basis,
      COUNT(*) AS sample_size,
      COUNT(DISTINCT player_id) AS player_count,
      AVG(encounter_score) AS avg_encounter_score,
      AVG(rounds) AS avg_rounds,
      AVG(damage_exchange_ratio) AS avg_damage_exchange_ratio,
      AVG(damage_dealt_per_round) AS avg_damage_dealt_per_round,
      AVG(damage_taken_per_round) AS avg_damage_taken_per_round,
      AVG(damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
      AVG(damage_taken_per_attack) AS avg_damage_taken_per_attack,
      AVG(avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
      AVG(crit_rate_dealt) AS avg_crit_rate_dealt,
      AVG(hull_repair_per_round) AS avg_hull_repair_per_round,
      AVG(net_hull_damage_after_repairs) AS avg_net_hull_damage_after_repairs
    FROM stfc_encounter_scored_battles
    GROUP BY
      comparison_key,
      encounter_family,
      battle_type,
      target_family,
      solo_or_group,
      ship_name,
      ship_level,
      fleet_grade,
      opponent_name,
      opponent_ship_name,
      opponent_ship_level,
      captain_name,
      bridge_crew,
      score_basis;

    CREATE VIEW stfc_battle_quality AS
    SELECT
      bc.event_id,
      bc.battle_id,
      bc.battle_time,
      bc.battle_type,
      bc.encounter_family,
      bc.target_family,
      bc.solo_or_group,
      bc.initiator_name,
      bc.target_name,
      bc.initiator_ship_name,
      bc.target_ship_name,
      COALESCE(bms.rounds, bc.rounds, 0) AS rounds,
      COALESCE(bms.attack_events, 0) AS attack_events,
      COALESCE(bms.ship_count, 0) AS ship_count,
      COALESCE(bms.actual_damage_taken, 0) AS actual_damage_taken,
      COALESCE(bms.battle_actual_damage_taken, bms.actual_damage_taken, 0) AS battle_actual_damage_taken,
      COALESCE(bms.player_damage_dealt_actual, 0) AS player_damage_dealt_actual,
      COALESCE(bms.player_damage_taken_actual, 0) AS player_damage_taken_actual,
      COALESCE(bms.player_shield_damage_taken, 0) AS player_shield_damage_taken,
      COALESCE(bms.player_hull_damage_taken, 0) AS player_hull_damage_taken,
      COALESCE(bms.player_damage_taken_before_mitigation, 0) AS player_damage_taken_before_mitigation,
      COALESCE(bms.player_attacks_dealt, 0) AS player_attacks_dealt,
      COALESCE(bms.player_attacks_taken, 0) AS player_attacks_taken,
      COALESCE(bms.player_crits_dealt, 0) AS player_crits_dealt,
      COALESCE(bms.player_crits_taken, 0) AS player_crits_taken,
      bms.player_crit_rate_dealt,
      COALESCE(bms.player_hull_repaired, 0) AS player_hull_repaired,
      COALESCE(bms.player_net_hull_damage_after_repairs, 0) AS player_net_hull_damage_after_repairs,
      bms.player_avg_overall_mitigation_pct,
      bms.player_initial_hhp,
      bms.player_final_hhp,
      bms.target_initial_hhp,
      bms.target_final_hhp,
      bms.player_damage_exchange_ratio,
      bms.inferred_initiator_wins,
      bms.analytics_initiator_wins,
      COALESCE(bms.damage_before_mitigation, 0) AS damage_before_mitigation,
      bms.avg_overall_mitigation_pct,
      bms.crit_rate,
      bms.total_repair,
      (
        100
        - CASE WHEN pb.parse_error IS NOT NULL THEN 45 ELSE 0 END
        - CASE WHEN COALESCE(bms.attack_events, 0) = 0 THEN 35 ELSE 0 END
        - CASE WHEN COALESCE(bms.rounds, bc.rounds, 0) <= 1 THEN 15 ELSE 0 END
        - CASE WHEN COALESCE(bms.ship_count, 0) < 2 THEN 15 ELSE 0 END
        - CASE WHEN COALESCE(bc.encounter_family, 'unknown') = 'unknown' THEN 10 ELSE 0 END
        - CASE WHEN COALESCE(bc.initiator_name, '') = '' OR lower(COALESCE(bc.initiator_name, '')) = 'unknown' THEN 10 ELSE 0 END
        - CASE WHEN COALESCE(bc.target_name, '') = '' OR lower(COALESCE(bc.target_name, '')) = 'unknown' THEN 10 ELSE 0 END
        - CASE WHEN COALESCE(bc.initiator_ship_name, '') = '' THEN 10 ELSE 0 END
        - CASE WHEN COALESCE(bc.target_ship_name, '') = '' THEN 10 ELSE 0 END
      ) AS quality_score,
      CASE
        WHEN pb.parse_error IS NOT NULL THEN 'bad'
        WHEN COALESCE(bms.attack_events, 0) = 0 THEN 'bad'
        WHEN (
          100
          - CASE WHEN COALESCE(bms.rounds, bc.rounds, 0) <= 1 THEN 15 ELSE 0 END
          - CASE WHEN COALESCE(bms.ship_count, 0) < 2 THEN 15 ELSE 0 END
          - CASE WHEN COALESCE(bc.encounter_family, 'unknown') = 'unknown' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.initiator_name, '') = '' OR lower(COALESCE(bc.initiator_name, '')) = 'unknown' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.target_name, '') = '' OR lower(COALESCE(bc.target_name, '')) = 'unknown' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.initiator_ship_name, '') = '' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.target_ship_name, '') = '' THEN 10 ELSE 0 END
        ) >= 85 THEN 'good'
        WHEN (
          100
          - CASE WHEN COALESCE(bms.rounds, bc.rounds, 0) <= 1 THEN 15 ELSE 0 END
          - CASE WHEN COALESCE(bms.ship_count, 0) < 2 THEN 15 ELSE 0 END
          - CASE WHEN COALESCE(bc.encounter_family, 'unknown') = 'unknown' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.initiator_name, '') = '' OR lower(COALESCE(bc.initiator_name, '')) = 'unknown' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.target_name, '') = '' OR lower(COALESCE(bc.target_name, '')) = 'unknown' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.initiator_ship_name, '') = '' THEN 10 ELSE 0 END
          - CASE WHEN COALESCE(bc.target_ship_name, '') = '' THEN 10 ELSE 0 END
        ) >= 65 THEN 'partial'
        ELSE 'noisy'
      END AS quality_bucket,
      trim(
        CASE WHEN pb.parse_error IS NOT NULL THEN 'parse_error; ' ELSE '' END ||
        CASE WHEN COALESCE(bms.attack_events, 0) = 0 THEN 'no_attack_events; ' ELSE '' END ||
        CASE WHEN COALESCE(bms.rounds, bc.rounds, 0) <= 1 THEN 'short_battle; ' ELSE '' END ||
        CASE WHEN COALESCE(bms.ship_count, 0) < 2 THEN 'missing_ship_rows; ' ELSE '' END ||
        CASE WHEN COALESCE(bc.encounter_family, 'unknown') = 'unknown' THEN 'unknown_encounter; ' ELSE '' END ||
        CASE WHEN COALESCE(bc.initiator_name, '') = '' OR lower(COALESCE(bc.initiator_name, '')) = 'unknown' THEN 'unknown_initiator; ' ELSE '' END ||
        CASE WHEN COALESCE(bc.target_name, '') = '' OR lower(COALESCE(bc.target_name, '')) = 'unknown' THEN 'unknown_target; ' ELSE '' END ||
        CASE WHEN COALESCE(bc.initiator_ship_name, '') = '' OR COALESCE(bc.target_ship_name, '') = '' THEN 'missing_ship_name; ' ELSE '' END ||
        CASE WHEN bms.inferred_initiator_wins IS NOT NULL AND bms.inferred_initiator_wins <> pb.initiator_wins THEN 'winner_inferred_from_hull; ' ELSE '' END
      ) AS quality_warnings
    FROM stfc_battle_context bc
    JOIN stfc_parsed_battles pb ON pb.event_id = bc.event_id
    LEFT JOIN stfc_battle_mcp_summary bms ON bms.event_id = bc.event_id;

    CREATE VIEW stfc_pvp_battle_evidence AS
    SELECT
      cb.event_id,
      cb.battle_id,
      cb.battle_time,
      cb.side,
      cb.comparison_key,
      bq.quality_bucket,
      bq.quality_score,
      bq.quality_warnings,
      cb.display_name,
      cb.player_id,
      cb.player_name,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.captain_name,
      cb.bridge_crew,
      cb.below_deck_crew,
      cb.opponent_name,
      cb.opponent_player_id,
      cb.opponent_ship_name,
      cb.opponent_ship_level,
      cb.opponent_fleet_grade,
      cb.rounds,
      cb.attacks_dealt,
      cb.attacks_taken,
      cb.damage_dealt_actual,
      cb.damage_taken_actual,
      cb.shield_damage_taken,
      cb.hull_damage_taken,
      cb.damage_dealt_per_round,
      cb.damage_taken_per_round,
      cb.damage_dealt_per_attack,
      cb.damage_taken_per_attack,
      cb.damage_exchange_ratio,
      cb.avg_overall_mitigation_pct,
      cb.avg_std_mitigation_pct,
      cb.avg_iso_mitigation_pct,
      cb.avg_apex_mitigation_pct,
      cb.crit_rate_dealt,
      cb.crit_rate_taken,
      cb.hull_repaired,
      cb.hull_repair_per_round,
      cb.net_hull_damage_after_repairs,
      cb.initial_hhp AS player_initial_hhp,
      cb.final_hhp AS player_final_hhp,
      cb.max_hhp AS player_max_hhp,
      cb.opponent_initial_hhp AS target_initial_hhp,
      cb.opponent_final_hhp AS target_final_hhp,
      cb.opponent_max_hhp AS target_max_hhp,
      bq.inferred_initiator_wins,
      bq.analytics_initiator_wins,
      CASE
        WHEN cb.side = 'initiator' THEN bq.analytics_initiator_wins
        WHEN bq.analytics_initiator_wins IS NULL THEN NULL
        ELSE CASE WHEN bq.analytics_initiator_wins = 1 THEN 0 ELSE 1 END
      END AS analytics_ship_wins,
      CASE
        WHEN cb.final_hhp IS NULL THEN NULL
        WHEN cb.final_hhp > 0 THEN 1
        ELSE 0
      END AS ship_survived,
      CASE
        WHEN cb.opponent_final_hhp IS NULL THEN NULL
        WHEN cb.opponent_final_hhp <= 0 THEN 1
        ELSE 0
      END AS opponent_destroyed,
      cb.encounter_score,
      cb.score_basis,
      CASE
        WHEN (
          CASE
            WHEN cb.side = 'initiator' THEN bq.analytics_initiator_wins
            WHEN bq.analytics_initiator_wins IS NULL THEN NULL
            ELSE CASE WHEN bq.analytics_initiator_wins = 1 THEN 0 ELSE 1 END
          END
        ) = 1 AND COALESCE(cb.damage_exchange_ratio, 0) >= 1 THEN 'won_positive_trade'
        WHEN (
          CASE
            WHEN cb.side = 'initiator' THEN bq.analytics_initiator_wins
            WHEN bq.analytics_initiator_wins IS NULL THEN NULL
            ELSE CASE WHEN bq.analytics_initiator_wins = 1 THEN 0 ELSE 1 END
          END
        ) = 1 THEN 'won_expensive_trade'
        WHEN (
          CASE
            WHEN cb.side = 'initiator' THEN bq.analytics_initiator_wins
            WHEN bq.analytics_initiator_wins IS NULL THEN NULL
            ELSE CASE WHEN bq.analytics_initiator_wins = 1 THEN 0 ELSE 1 END
          END
        ) = 0 AND COALESCE(cb.damage_exchange_ratio, 0) >= 1 THEN 'lost_positive_trade'
        WHEN (
          CASE
            WHEN cb.side = 'initiator' THEN bq.analytics_initiator_wins
            WHEN bq.analytics_initiator_wins IS NULL THEN NULL
            ELSE CASE WHEN bq.analytics_initiator_wins = 1 THEN 0 ELSE 1 END
          END
        ) = 0 THEN 'lost_negative_trade'
        ELSE 'unknown'
      END AS pvp_trade_result,
      CASE
        WHEN COALESCE(cb.final_hhp, 0) <= 0 THEN 'player_destroyed'
        WHEN COALESCE(cb.net_hull_damage_after_repairs, 0) <= 0 THEN 'no_net_hull_loss'
        WHEN COALESCE(cb.hull_repaired, 0) > 0 THEN 'survived_with_repairs'
        ELSE 'survived'
      END AS pvp_survival_note
    FROM stfc_encounter_scored_battles cb
    LEFT JOIN stfc_battle_quality bq ON bq.event_id = cb.event_id
    WHERE cb.battle_type = 'pvp';

    CREATE VIEW stfc_comparison_groups AS
    SELECT
      cb.comparison_key,
      cb.encounter_family,
      cb.battle_type,
      cb.target_family,
      cb.solo_or_group,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.opponent_ship_name,
      cb.opponent_ship_level,
      COUNT(*) AS sample_size,
      COUNT(DISTINCT cb.player_id) AS player_count,
      AVG(bq.quality_score) AS avg_quality_score,
      SUM(CASE WHEN bq.quality_bucket = 'good' THEN 1 ELSE 0 END) AS good_samples,
      SUM(CASE WHEN bq.quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) AS usable_samples,
      AVG(cb.encounter_score) AS avg_encounter_score,
      AVG(cb.damage_exchange_ratio) AS avg_damage_exchange_ratio,
      AVG(cb.damage_dealt_per_round) AS avg_damage_dealt_per_round,
      AVG(cb.damage_taken_per_round) AS avg_damage_taken_per_round,
      AVG(cb.damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
      AVG(cb.damage_taken_per_attack) AS avg_damage_taken_per_attack,
      AVG(cb.avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
      AVG(cb.crit_rate_dealt) AS avg_crit_rate_dealt,
      AVG(cb.hull_repair_per_round) AS avg_hull_repair_per_round,
      CASE
        WHEN SUM(CASE WHEN bq.quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) >= 10 THEN 'strong'
        WHEN SUM(CASE WHEN bq.quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) >= 4 THEN 'medium'
        WHEN SUM(CASE WHEN bq.quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) >= 1 THEN 'thin'
        ELSE 'not_enough'
      END AS evidence_level
    FROM stfc_encounter_scored_battles cb
    LEFT JOIN stfc_battle_quality bq ON bq.event_id = cb.event_id
    GROUP BY
      cb.comparison_key,
      cb.encounter_family,
      cb.battle_type,
      cb.target_family,
      cb.solo_or_group,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.opponent_ship_name,
      cb.opponent_ship_level;

    CREATE VIEW stfc_player_ship_baseline AS
    SELECT
      COALESCE(cb.player_id, cb.display_name, cb.player_name, 'unknown') AS player_key,
      cb.display_name,
      cb.player_id,
      cb.player_name,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.encounter_family,
      cb.target_family,
      cb.solo_or_group,
      COUNT(*) AS sample_size,
      COUNT(DISTINCT cb.comparison_key) AS comparison_group_count,
      AVG(bq.quality_score) AS avg_quality_score,
      SUM(CASE WHEN bq.quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) AS usable_samples,
      AVG(cb.encounter_score) AS avg_encounter_score,
      AVG(cb.damage_exchange_ratio) AS avg_damage_exchange_ratio,
      AVG(cb.damage_dealt_per_round) AS avg_damage_dealt_per_round,
      AVG(cb.damage_taken_per_round) AS avg_damage_taken_per_round,
      AVG(cb.damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
      AVG(cb.damage_taken_per_attack) AS avg_damage_taken_per_attack,
      AVG(cb.avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
      AVG(cb.crit_rate_dealt) AS avg_crit_rate_dealt,
      AVG(cb.hull_repair_per_round) AS avg_hull_repair_per_round,
      AVG(cb.offense_rating) AS avg_offense_rating,
      AVG(cb.defense_rating) AS avg_defense_rating,
      AVG(cb.health_rating) AS avg_health_rating,
      AVG(cb.officer_rating) AS avg_officer_rating,
      AVG(cb.deflector_rating) AS avg_deflector_rating,
      AVG(cb.forbidden_tech_rating) AS avg_forbidden_tech_rating,
      (
        SELECT captain_name
        FROM stfc_encounter_scored_battles best
        WHERE COALESCE(best.player_id, best.display_name, best.player_name, 'unknown') = COALESCE(cb.player_id, cb.display_name, cb.player_name, 'unknown')
          AND COALESCE(best.ship_name, '') = COALESCE(cb.ship_name, '')
          AND COALESCE(best.encounter_family, '') = COALESCE(cb.encounter_family, '')
          AND COALESCE(best.target_family, '') = COALESCE(cb.target_family, '')
          AND COALESCE(best.solo_or_group, '') = COALESCE(cb.solo_or_group, '')
        ORDER BY best.encounter_score DESC
        LIMIT 1
      ) AS best_observed_captain,
      (
        SELECT bridge_crew
        FROM stfc_encounter_scored_battles best
        WHERE COALESCE(best.player_id, best.display_name, best.player_name, 'unknown') = COALESCE(cb.player_id, cb.display_name, cb.player_name, 'unknown')
          AND COALESCE(best.ship_name, '') = COALESCE(cb.ship_name, '')
          AND COALESCE(best.encounter_family, '') = COALESCE(cb.encounter_family, '')
          AND COALESCE(best.target_family, '') = COALESCE(cb.target_family, '')
          AND COALESCE(best.solo_or_group, '') = COALESCE(cb.solo_or_group, '')
        ORDER BY best.encounter_score DESC
        LIMIT 1
      ) AS best_observed_bridge
    FROM stfc_encounter_scored_battles cb
    LEFT JOIN stfc_battle_quality bq ON bq.event_id = cb.event_id
    GROUP BY
      player_key,
      cb.display_name,
      cb.player_id,
      cb.player_name,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.encounter_family,
      cb.target_family,
      cb.solo_or_group;

    CREATE VIEW stfc_battle_evidence_summary AS
    SELECT
      cb.event_id,
      cb.battle_id,
      cb.battle_time,
      cb.comparison_key,
      bq.quality_bucket,
      bq.quality_score,
      bq.quality_warnings,
      cg.evidence_level,
      cg.usable_samples AS comparable_usable_samples,
      cb.display_name,
      cb.player_id,
      cb.ship_name,
      cb.ship_level,
      cb.fleet_grade,
      cb.encounter_family,
      cb.target_family,
      cb.solo_or_group,
      cb.opponent_name,
      cb.opponent_ship_name,
      cb.opponent_ship_level,
      cb.captain_name,
      cb.bridge_crew,
      cb.encounter_score,
      cb.score_basis,
      cb.damage_exchange_ratio,
      bq.battle_actual_damage_taken,
      bq.player_damage_dealt_actual,
      bq.player_damage_taken_actual,
      bq.player_shield_damage_taken,
      bq.player_hull_damage_taken,
      bq.player_damage_taken_before_mitigation,
      bq.player_attacks_dealt,
      bq.player_attacks_taken,
      bq.player_crits_dealt,
      bq.player_crits_taken,
      bq.player_crit_rate_dealt,
      bq.player_hull_repaired,
      bq.player_net_hull_damage_after_repairs,
      bq.player_avg_overall_mitigation_pct,
      bq.player_initial_hhp,
      bq.player_final_hhp,
      bq.target_initial_hhp,
      bq.target_final_hhp,
      bq.player_damage_exchange_ratio,
      bq.inferred_initiator_wins,
      bq.analytics_initiator_wins,
      cb.damage_dealt_per_round,
      cb.damage_taken_per_round,
      cb.damage_dealt_per_attack,
      cb.damage_taken_per_attack,
      cb.avg_overall_mitigation_pct,
      cb.avg_std_mitigation_pct,
      cb.avg_iso_mitigation_pct,
      cb.avg_apex_mitigation_pct,
      cb.crit_rate_dealt,
      cb.hull_repair_per_round,
      cb.offense_rating,
      cb.defense_rating,
      cb.health_rating,
      cb.officer_rating,
      cb.deflector_rating,
      cb.forbidden_tech_rating,
      CASE
        WHEN bq.quality_bucket = 'bad' THEN 'Do not use as evidence until parse/data issues are fixed.'
        WHEN cg.evidence_level IN ('not_enough', 'thin') THEN 'Usable as a single observation, but comparison confidence is low.'
        WHEN cb.encounter_score >= cg.avg_encounter_score THEN 'Above its comparable group for the encounter scoring model.'
        ELSE 'Below its comparable group for the encounter scoring model.'
      END AS evidence_note
    FROM stfc_encounter_scored_battles cb
    LEFT JOIN stfc_battle_quality bq ON bq.event_id = cb.event_id
    LEFT JOIN stfc_comparison_groups cg ON cg.comparison_key = cb.comparison_key;

    CREATE VIEW stfc_game_entity_catalog AS
    SELECT
      CAST(e.id AS TEXT) AS entity_id,
      e.type AS entity_type,
      e.loca_id,
      COALESCE(e.name, l.text) AS display_name,
      l.text AS human_text,
      e.raw_json,
      'entities' AS source_table
    FROM entities e
    LEFT JOIN stfc_loca l
      ON l.loca_id = e.loca_id
     AND l.lang = 'en'
    UNION ALL
    SELECT
      CAST(se.entity_id AS TEXT) AS entity_id,
      se.entity_type,
      se.loca_id,
      COALESCE(se.name, l.text) AS display_name,
      l.text AS human_text,
      se.json AS raw_json,
      'stfc_space_entities' AS source_table
    FROM stfc_space_entities se
    LEFT JOIN stfc_loca l
      ON l.loca_id = se.loca_id
     AND l.lang = 'en';

    CREATE VIEW stfc_hostile_catalog AS
    SELECT
      CAST(e.id AS TEXT) AS hostile_id,
      e.loca_id,
      COALESCE(e.name, l.text) AS hostile_name,
      lower(COALESCE(e.name, l.text, 'unknown')) AS hostile_family,
      json_extract(e.raw_json, '$.level') AS level,
      json_extract(e.raw_json, '$.strength') AS strength,
      json_extract(e.raw_json, '$.warp') AS warp,
      json_extract(e.raw_json, '$.warp_with_superhighway') AS warp_with_superhighway,
      json_extract(e.raw_json, '$.ship_type') AS ship_type,
      CASE json_extract(e.raw_json, '$.ship_type')
        WHEN 2 THEN 'interceptor'
        WHEN 5 THEN 'explorer'
        WHEN 7 THEN 'battleship'
        ELSE 'unknown'
      END AS ship_type_name,
      json_extract(e.raw_json, '$.hull_type') AS hull_type,
      CASE json_extract(e.raw_json, '$.hull_type')
        WHEN 0 THEN 'explorer'
        WHEN 1 THEN 'interceptor'
        WHEN 2 THEN 'battleship'
        WHEN 3 THEN 'survey'
        WHEN 5 THEN 'armada'
        ELSE 'unknown'
      END AS hull_type_name,
      json_extract(e.raw_json, '$.rarity') AS rarity,
      json_extract(e.raw_json, '$.is_scout') AS is_scout,
      json_extract(e.raw_json, '$.is_outpost') AS is_outpost,
      json_extract(e.raw_json, '$.faction.id') AS faction_id,
      json_extract(e.raw_json, '$.faction.loca_id') AS faction_loca_id,
      json_extract(e.raw_json, '$.systems') AS systems_json,
      json_extract(e.raw_json, '$.resources') AS rewards_json,
      e.raw_json
    FROM entities e
    LEFT JOIN stfc_loca l
      ON l.loca_id = e.loca_id
     AND l.lang = 'en'
    WHERE e.type = 'hostile';

    CREATE VIEW stfc_hostile_component_catalog AS
    SELECT
      CAST(e.id AS TEXT) AS hostile_id,
      COALESCE(e.name, l.text) AS hostile_name,
      json_extract(e.raw_json, '$.level') AS level,
      c.key AS component_index,
      json_extract(c.value, '$.id') AS component_id,
      json_extract(c.value, '$.loca_id') AS component_loca_id,
      COALESCE(cl.text, json_extract(c.value, '$.data.tag')) AS component_name,
      json_extract(c.value, '$.data.tag') AS component_tag,
      json_extract(c.value, '$.data.shots') AS shots,
      COALESCE(
        json_extract(c.value, '$.data.damage'),
        json_extract(c.value, '$.data.maximum_damage'),
        json_extract(c.value, '$.data.minimum_damage')
      ) AS damage,
      json_extract(c.value, '$.data.minimum_damage') AS minimum_damage,
      json_extract(c.value, '$.data.maximum_damage') AS maximum_damage,
      COALESCE(
        json_extract(c.value, '$.data.piercing'),
        json_extract(c.value, '$.data.penetration'),
        json_extract(c.value, '$.data.modulation')
      ) AS piercing,
      json_extract(c.value, '$.data.accuracy') AS accuracy,
      COALESCE(json_extract(c.value, '$.data.armor_piercing'), json_extract(c.value, '$.data.penetration')) AS armor_piercing,
      COALESCE(json_extract(c.value, '$.data.shield_piercing'), json_extract(c.value, '$.data.modulation')) AS shield_piercing,
      COALESCE(json_extract(c.value, '$.data.critical_chance'), json_extract(c.value, '$.data.crit_chance')) AS critical_chance,
      COALESCE(json_extract(c.value, '$.data.critical_damage'), json_extract(c.value, '$.data.crit_modifier')) AS critical_damage,
      json_extract(c.value, '$.data.mitigation') AS mitigation,
      json_extract(c.value, '$.data.hp') AS hp,
      json_extract(c.value, '$.data.regen_time') AS regen_time,
      json_extract(c.value, '$.data.abilities') AS abilities_json,
      c.value AS raw_json
    FROM entities e
    JOIN json_each(e.raw_json, '$.components') c
    LEFT JOIN stfc_loca l
      ON l.loca_id = e.loca_id
     AND l.lang = 'en'
    LEFT JOIN stfc_loca cl
      ON cl.loca_id = json_extract(c.value, '$.loca_id')
     AND cl.lang = 'en'
    WHERE e.type = 'hostile';

    CREATE VIEW stfc_hostile_ability_catalog AS
    SELECT
      hc.hostile_id,
      hc.hostile_name,
      hc.level,
      hc.component_id,
      hc.component_name,
      hc.component_tag,
      a.key AS ability_index,
      json_extract(a.value, '$.id') AS ability_id,
      json_extract(a.value, '$.loca_id') AS ability_loca_id,
      al.text AS ability_name,
      json_extract(a.value, '$.index') AS ability_stat_index,
      json_extract(a.value, '$.value_is_percentage') AS value_is_percentage,
      json_extract(a.value, '$.show_percentage') AS show_percentage,
      json_extract(a.value, '$.values') AS values_json,
      a.value AS raw_json
    FROM stfc_hostile_component_catalog hc
    JOIN json_each(hc.abilities_json) a
    LEFT JOIN stfc_loca al
      ON al.loca_id = json_extract(a.value, '$.loca_id')
     AND al.lang = 'en';

    CREATE VIEW stfc_entity_alias_catalog AS
    SELECT
      lower(display_name) AS alias,
      entity_type AS canonical_type,
      entity_id AS canonical_id,
      display_name AS canonical_name,
      'generated_from_game_data_name' AS alias_source,
      0.9 AS confidence
    FROM stfc_game_entity_catalog
    WHERE display_name IS NOT NULL
    UNION
    SELECT
      lower(replace(replace(replace(display_name, '.', ''), '''', ''), ' ', '')) AS alias,
      entity_type,
      entity_id,
      display_name,
      'generated_compact_name',
      0.75
    FROM stfc_game_entity_catalog
    WHERE display_name IS NOT NULL
    UNION
    SELECT
      lower(alias) AS alias,
      canonical_type,
      canonical_id,
      canonical_name,
      COALESCE(source_id, 'manual') AS alias_source,
      confidence
    FROM stfc_mechanics_aliases;

    CREATE VIEW stfc_battle_active_modifier_details AS
    WITH resolved AS (
      SELECT
        m.*,
        g.entity_type AS modifier_type,
        trim(replace(replace(replace(replace(replace(replace(
          COALESCE(g.display_name, g.human_text, 'Modifier ' || CAST(m.buff_id AS TEXT)),
          '+{0:P0}', ''
        ), '+{0:p0}', ''), '{0:P0}', ''), '{0:p0}', ''), '  ', ' '), '  ', ' ')) AS clean_modifier_name
      FROM stfc_battle_active_modifiers m
      LEFT JOIN stfc_game_entity_catalog g
        ON g.entity_id = CAST(m.buff_id AS TEXT)
    )
    SELECT
      modifier_key,
      event_id,
      battle_id,
      battle_time,
      ship_id,
      side,
      display_name,
      player_id,
      player_name,
      ship_name,
      buff_id,
      activator_id,
      rank,
      clean_modifier_name ||
        CASE WHEN rank IS NOT NULL AND rank > 0 THEN ' R' || CAST(rank AS TEXT) ELSE '' END AS modifier_label,
      modifier_type,
      activation_time,
      expiry_time,
      is_timed,
      CASE
        WHEN lower(clean_modifier_name) GLOB '*mining*'
          OR lower(clean_modifier_name) GLOB '*warp*'
          OR lower(clean_modifier_name) GLOB '*impulse*'
          OR lower(clean_modifier_name) GLOB '*build*'
          OR lower(clean_modifier_name) GLOB '*research*'
          OR lower(clean_modifier_name) GLOB '*treasury*'
        THEN 0
        WHEN lower(clean_modifier_name) GLOB '*hostile*'
          OR lower(clean_modifier_name) GLOB '*armada*'
          OR lower(clean_modifier_name) GLOB '*pvp*'
          OR lower(clean_modifier_name) GLOB '*outpost*'
          OR lower(clean_modifier_name) GLOB '*station*'
          OR lower(clean_modifier_name) GLOB '*damage*'
          OR lower(clean_modifier_name) GLOB '*weapon*'
          OR lower(clean_modifier_name) GLOB '*crit*'
          OR lower(clean_modifier_name) GLOB '*mitigation*'
          OR lower(clean_modifier_name) GLOB '*shield*'
          OR lower(clean_modifier_name) GLOB '*hull*'
          OR lower(clean_modifier_name) GLOB '*health*'
          OR lower(clean_modifier_name) GLOB '*armor*'
          OR lower(clean_modifier_name) GLOB '*dodge*'
          OR lower(clean_modifier_name) GLOB '*pierc*'
          OR lower(clean_modifier_name) GLOB '*accuracy*'
          OR lower(clean_modifier_name) GLOB '*iso*'
          OR lower(clean_modifier_name) GLOB '*isolytic*'
          OR lower(clean_modifier_name) GLOB '*apex*'
          OR lower(clean_modifier_name) GLOB '*loot*'
          OR lower(clean_modifier_name) GLOB '*reward*'
          OR lower(clean_modifier_name) GLOB '*repair*'
        THEN 1
        ELSE 0
      END AS is_battle_relevant,
      raw_json,
      updated_at
    FROM resolved;

    CREATE VIEW stfc_mcp_data_catalog AS
    SELECT 'stfc_battle_mcp_summary' AS object_name, 'view' AS object_type,
           'One row per battle with rounds, damage, mitigation averages, crit rate, and repair totals.' AS purpose,
           'Use for broad questions like who won, how much damage happened, repair per round, crit rate, and overall battle health.' AS use_when
    UNION ALL
    SELECT 'stfc_ship_battle_summary', 'view',
           'One row per ship per battle with dealt/taken damage, repairs, mitigation averages, crits, and final HP.',
           'Use for smarter explanations of why a ship won/lost, who carried damage, who survived, or whether repair offset hull damage.'
    UNION ALL
    SELECT 'stfc_attack_mitigation', 'view',
           'One row per attack with standard, isolytic, apex, shield, hull, actual damage, and derived mitigation percentages.',
           'Use for mitigation, damage type, weapon, crit, round-by-round, or attack-level analysis.'
    UNION ALL
    SELECT 'stfc_hull_repair', 'view',
           'One row per HULL_REPAIR event parsed from the battle log.',
           'Use for healing, hull repair, sustain, or repair timing questions.'
    UNION ALL
    SELECT 'stfc_hostile_rep_gains', 'table',
           'One row per hostile battle reputation resource delta parsed from stfc_events.raw_json resources_dropped.',
           'Use for questions about which hostiles gain or lose Federation, Klingon, Romulan, Rogue, Bajoran, Ex-Borg, or other reputation.'
    UNION ALL
    SELECT 'stfc_battle_repair_summary', 'view',
           'One row per battle with total hull repair and average repair per round.',
           'Use for average repair per round or total sustain questions.'
    UNION ALL
    SELECT 'stfc_officer_trigger_summary', 'view',
           'One row per officer ability per ship per battle with trigger counts and first/last trigger rounds.',
           'Use for questions about which officers fired, how often, and whether a crew mattered.'
    UNION ALL
    SELECT 'stfc_officer_catalog', 'table',
           'Static officer roster from all.json with names, faction, rarity, max rank, flavor text, and raw source JSON.',
           'Use to identify an officer before joining to ability text or observed battle performance.'
    UNION ALL
    SELECT 'stfc_officer_ability_catalog', 'table',
           'Static captain, bridge, and below-decks ability text and rank values for each officer from all.json translations.',
           'Use when explaining what an officer is supposed to do before comparing that expectation to observed battle data.'
    UNION ALL
    SELECT 'stfc_officer_capability_rules', 'table',
           'Manual and evidence-backed officer restrictions, nerfs, level caps, hostile exclusions, and crew combo conflicts.',
           'Use with officer_recommendation_context before recommending officers whose abilities are conditional, capped, or disabled in some encounters.'
    UNION ALL
    SELECT 'stfc_battle_context', 'view',
           'One row per battle with player names, ship names, hostile/player target, side labels, battle type, and basic round context.',
           'Use first when deciding which battles are comparable and whether the fight is PvE, PvP, or unknown.'
    UNION ALL
    SELECT 'stfc_ship_build_snapshot', 'view',
           'One row per ship per battle combining ship metadata, fleet ratings, active buff JSON, HP/SHield, mitigation, crit, repair, and derived per-attack metrics.',
           'Use to explain why two same-tier ships performed differently: ratings, tech, repairs, mitigation, and damage output.'
    UNION ALL
    SELECT 'stfc_battle_active_modifier_details', 'view',
           'One row per active battle modifier with resolved labels for timed boosts, exos, consumables, and other active buff rows captured from each ship build snapshot.',
           'Use when comparing runs where FT, CT, projectile, exo, timed boost, or passive active-buff differences may explain a battle result.'
    UNION ALL
    SELECT 'stfc_player_profile_snapshots', 'table',
           'Time-stamped player state snapshots with ops level, player power, alliance, faction/reputation JSON, source, confidence, and raw source JSON.',
           'Use when predictions need player context that is not fully present in battle logs, such as ops level or stale-vs-current profile evidence.'
    UNION ALL
    SELECT 'stfc_player_ship_snapshots', 'table',
           'Time-stamped player ship snapshots with ship level, tier, strength, refits, projectile, forbidden tech, chaos tech, artifacts, and research modifier JSON.',
           'Use to explain why two players with the same named ship may perform differently.'
    UNION ALL
    SELECT 'stfc_player_officer_snapshots', 'table',
           'Time-stamped player officer ownership/level/rank snapshots.',
           'Use with stfc_officer_ability_catalog and observed trigger data to judge whether the player can run a recommended officer and whether it should fire.'
    UNION ALL
    SELECT 'stfc_player_research_snapshots', 'table',
           'Time-stamped player research levels and values by category.',
           'Use to explain expected performance gaps caused by research, especially when battle-log ratings alone do not explain the difference.'
    UNION ALL
    SELECT 'stfc_player_building_snapshots', 'table',
           'Time-stamped station building levels and values.',
           'Use when ops/building state matters to prediction confidence or ship stat differences.'
    UNION ALL
    SELECT 'stfc_player_modifier_snapshots', 'table',
           'Time-stamped modifier rows for research, buildings, artifacts, refits, projectiles, forbidden tech, chaos tech, and other stat sources.',
           'Use as the normalized prediction input for modifiers when available.'
    UNION ALL
    SELECT 'stfc_battle_prediction_context', 'view',
           'Joins battle-log ship evidence to the latest player/ship profile snapshots and exposes the exact context available for prediction.',
           'Use before making ship or crew recommendations so the answer can state what is known, missing, and inferred.'
    UNION ALL
    SELECT 'stfc_prediction_confidence', 'view',
           'Adds high/medium/low/battle_log_only confidence labels and reasons to battle prediction context.',
           'Use to avoid over-claiming when research, building, officer, or tech snapshots are missing or stale.'
    UNION ALL
    SELECT 'stfc_crew_setup_summary', 'view',
           'One row per ship per battle with captain, bridge crew, below deck crew, ship, level, and player.',
           'Use to identify the exact observed crew setup before comparing results.'
    UNION ALL
    SELECT 'stfc_comparable_battles', 'view',
           'One row per ship per battle with opponent context and a comparison_key built from ship, grade, level, opponent, and opponent level.',
           'Use as the main comparison surface for same ship/same target/similar build questions.'
    UNION ALL
    SELECT 'stfc_positional_crew_loadouts', 'view',
           'One row per ship per battle with explicit captain, left/right bridge, and seven below-deck slots plus quality and performance metrics.',
           'Use for controlled crew tests that hold player, ship, target, and every other officer slot constant while changing exactly one officer.'
    UNION ALL
    SELECT 'stfc_observed_crew_performance', 'view',
           'Aggregates comparable battles by ship, opponent, captain, and bridge crew with sample size and observed averages.',
           'Use to answer what crew worked best in observed data, with confidence from sample size.'
    UNION ALL
    SELECT 'stfc_officer_observed_impact', 'view',
           'Aggregates comparable battles by officer and role with observed damage, mitigation, repair, crit, and trigger averages.',
           'Use to evaluate whether an officer helped or hurt in comparable observed battles.'
    UNION ALL
    SELECT 'stfc_build_difference_summary', 'view',
           'Adds cohort averages and deltas to comparable battles for ratings and performance metrics.',
           'Use to explain why one player ship differs from another or from the average comparable ship.'
    UNION ALL
    SELECT 'stfc_encounter_scored_battles', 'view',
           'One row per comparable ship battle with an encounter-aware score and explanation of the scoring basis.',
           'Use when ranking individual battles, but always filter by encounter_family because hostiles, armadas, PvP, and outposts use different score logic.'
    UNION ALL
    SELECT 'stfc_encounter_score_summary', 'view',
           'Aggregates encounter-aware scores by comparable ship, target family, solo/group, captain, and bridge crew.',
           'Use to answer which observed setup worked best for a fight type without mixing hostile, armada, PvP, and outpost priorities.'
    UNION ALL
    SELECT 'stfc_battle_quality', 'view',
           'One row per battle with quality score, bucket, player-side damage fields, battle-wide damage fields, and warnings such as short battle or inferred winner.',
           'Use before trusting any battle as evidence. For player survivability use player_damage_taken_actual, not actual_damage_taken, because actual_damage_taken is battle-wide damage to all defenders.'
    UNION ALL
    SELECT 'stfc_comparison_groups', 'view',
           'One row per normalized comparison key with sample size, player count, quality, evidence level, and average performance metrics.',
           'Use to find whether there is enough comparable evidence before saying one crew or build is better.'
    UNION ALL
    SELECT 'stfc_player_ship_baseline', 'view',
           'Aggregates observed player ship performance by encounter, target family, and solo/group, including ratings and best observed crew.',
           'Use to explain how a specific player ship usually performs and why it may differ from another player with the same ship.'
    UNION ALL
    SELECT 'stfc_battle_evidence_summary', 'view',
           'One row per ship in a battle with quality, comparison group evidence level, score basis, player-side damage fields, performance metrics, ratings, and evidence note.',
           'Use as the MCP first-stop summary for asking whether a battle is useful and what it proves.'
    UNION ALL
    SELECT 'stfc_pvp_battle_evidence', 'view',
           'PvP-only evidence rows with opponent ship, win/loss inference, damage trade, hull cost, crit pressure, mitigation split, and PvP trade result.',
           'Use before answering PvP questions. PvP should be judged by outcome, trade quality, survival cost, mitigation/APEX, crit pressure, and repeatability, not by fastest rounds alone.'
    UNION ALL
    SELECT 'stfc_game_entity_catalog', 'view',
           'Unified game-data entity lookup over entities and stfc_space_entities with localized human text.',
           'Use when resolving game ids, names, ships, officers, research, forbidden tech, buildings, resources, systems, and raw game-data JSON.'
    UNION ALL
    SELECT 'stfc_hostile_catalog', 'view',
           'One row per hostile with localized name, level, strength, warp, faction, ship/hull type, systems, rewards, and raw JSON.',
           'Use before judging hostile battles so raw target ids can be mapped to real hostile mechanics and context.'
    UNION ALL
    SELECT 'stfc_battle_hostile_matches', 'table',
           'Materialized resolved hostile profile per battle by matching target level plus target hull/shield HP to the hostile catalog.',
           'Use when stfc_parsed_battles only has raw ids like mar_72 but the answer needs the real hostile family such as Venari Ral or V''ger.'
    UNION ALL
    SELECT 'stfc_group_armada_participants', 'table',
           'Materialized one row per player-side ship in group/solo-armada style battles, with crew, ship, damage, repair, mitigation, team totals, damage share, and rank.',
           'Use when an armada cohort row is not enough and the answer needs all participating ships or each participant damage contribution.'
    UNION ALL
    SELECT 'stfc_group_armada_summary', 'table',
           'Materialized one row per group/solo-armada style battle with participant count, player count, team totals, and top damage contributor.',
           'Use to distinguish one armada event from repeated ship rows and to report full team totals for an armada.'
    UNION ALL
    SELECT 'stfc_hostile_component_catalog', 'view',
           'One row per hostile component or weapon with component tags, damage, shots, piercing, crit, mitigation, HP, and ability JSON when present.',
           'Use to explain hostile weapons, mitigation pressure, shield/hull stats, and why an encounter hits differently.'
    UNION ALL
    SELECT 'stfc_hostile_ability_catalog', 'view',
           'One row per hostile component ability/buff with localized ability text and value JSON.',
           'Use to inspect hostile buffs and special mechanics from game data instead of guessing from battle results.'
    UNION ALL
    SELECT 'stfc_entity_alias_catalog', 'view',
           'Generated and manual aliases that map common user wording to canonical game-data entities.',
           'Use to resolve names like vengeance, vger, solomada, officer nicknames, raw target family labels, and community shorthand.';

    CREATE VIEW stfc_mechanics_catalog AS
    SELECT 'stfc_expectation_profiles' AS object_name, 'table' AS object_type,
           'Encounter expectation profiles: required context, key stats, warning signs, and judgment rules.' AS purpose,
           'Use before judging whether battle performance was good or bad for a known encounter type.' AS use_when
    UNION ALL
    SELECT 'stfc_encounter_rules', 'table',
           'Source-backed rules for PvE, Armadas, Mining, PvP, Academy Drones, and other encounter families.',
           'Use for hard rules like Armada debuff stacking, hostile weapon counters, and critical mitigation requirements.'
    UNION ALL
    SELECT 'stfc_recommended_crews', 'table',
           'Source-backed crew recommendations by encounter type and hostile family.',
           'Use when asked what crew should be used or whether a current crew matched known expectations.'
    UNION ALL
    SELECT 'stfc_stat_sources', 'table',
           'Structured sources of important stats such as critical mitigation.',
           'Use when asked where a stat comes from, what scope it applies in, or what is missing from a build.'
    UNION ALL
    SELECT 'stfc_mechanics_sources', 'table',
           'Source metadata for mechanics rules, including Scopely URLs and user-supplied notes.',
           'Use for citations and confidence labels.';

    CREATE VIEW stfc_expectation_profile_details AS
    SELECT
      p.profile_id,
      p.encounter_type,
      p.applies_to,
      p.required_context,
      p.key_stats,
      p.useful_metrics,
      p.warning_signals,
      p.expectation_text,
      p.source_ids,
      p.confidence,
      (
        SELECT COUNT(*)
        FROM stfc_encounter_rules r
        WHERE r.encounter_type = p.encounter_type
          AND (p.applies_to IS NULL OR r.applies_to IS NULL OR r.applies_to = p.applies_to)
      ) AS rule_count,
      (
        SELECT COUNT(*)
        FROM stfc_recommended_crews c
        WHERE c.encounter_type = p.encounter_type
          AND (p.applies_to IS NULL OR c.applies_to IS NULL OR c.applies_to = p.applies_to)
      ) AS crew_count
    FROM stfc_expectation_profiles p;
`);

    installDerivedInvalidation(db);
    cleanupUnusedTables();
    if (process.env.STFC_REFRESH_DERIVED_ON_START?.toLowerCase() === "true") {
        populateDerivedTables();
    }
}

function upsertRecentShipBuilds(whereSql = "", params: unknown[] = []) {
    db.prepare(`
      INSERT OR REPLACE INTO stfc_recent_ship_builds (
        cache_key,
        event_id,
        battle_id,
        battle_time,
        ship_id,
        side,
        display_name,
        player_id,
        player_name,
        ship_name,
        ship_level,
        hull_id,
        fleet_grade,
        offense_rating,
        defense_rating,
        health_rating,
        officer_rating,
        deflector_rating,
        forbidden_tech_rating,
        battle_type,
        encounter_family,
        target_family,
        solo_or_group,
        opponent_name,
        opponent_ship_name,
        opponent_ship_level,
        captain_name,
        bridge_crew,
        below_deck_crew,
        rounds,
        attacks_dealt,
        attacks_taken,
        damage_dealt_per_round,
        damage_taken_per_round,
        damage_exchange_ratio,
        avg_overall_mitigation_pct,
        crit_rate_dealt,
        hull_repair_per_round,
        updated_at
      )
      SELECT
        CAST(event_id AS TEXT) || ':' || COALESCE(CAST(ship_id AS TEXT), '') || ':' || COALESCE(side, ''),
        event_id,
        battle_id,
        battle_time,
        ship_id,
        side,
        display_name,
        player_id,
        player_name,
        ship_name,
        ship_level,
        hull_id,
        fleet_grade,
        offense_rating,
        defense_rating,
        health_rating,
        officer_rating,
        deflector_rating,
        forbidden_tech_rating,
        battle_type,
        encounter_family,
        target_family,
        solo_or_group,
        opponent_name,
        opponent_ship_name,
        opponent_ship_level,
        captain_name,
        bridge_crew,
        below_deck_crew,
        rounds,
        attacks_dealt,
        attacks_taken,
        damage_dealt_per_round,
        damage_taken_per_round,
        damage_exchange_ratio,
        avg_overall_mitigation_pct,
        crit_rate_dealt,
        hull_repair_per_round,
        CURRENT_TIMESTAMP
      FROM stfc_comparable_battles
      WHERE ship_name IS NOT NULL
        AND (captain_name IS NOT NULL OR bridge_crew IS NOT NULL)
        ${whereSql}
    `).run(...params);
}

function refreshBattleActiveModifiers(whereSql = "", params: unknown[] = []) {
    db.prepare(`
      INSERT OR REPLACE INTO stfc_battle_active_modifiers (
        modifier_key,
        event_id,
        battle_id,
        battle_time,
        ship_id,
        side,
        display_name,
        player_id,
        player_name,
        ship_name,
        buff_id,
        activator_id,
        rank,
        activation_time,
        expiry_time,
        is_timed,
        raw_json,
        updated_at
      )
      SELECT
        CAST(s.event_id AS TEXT)
          || ':' || COALESCE(CAST(s.ship_id AS TEXT), '')
          || ':' || COALESCE(s.side, '')
          || ':' || COALESCE(CAST(COALESCE(json_extract(buff.value, '$.buff_id'), json_extract(buff.value, '$.id')) AS TEXT), '')
          || ':' || COALESCE(CAST(json_extract(buff.value, '$.activator_id') AS TEXT), '')
          || ':' || COALESCE(CAST(json_extract(rank.value, '$') AS TEXT), '0'),
        s.event_id,
        s.battle_id,
        s.battle_time,
        CAST(s.ship_id AS TEXT),
        s.side,
        s.display_name,
        s.player_id,
        s.player_name,
        s.ship_name,
        CAST(COALESCE(json_extract(buff.value, '$.buff_id'), json_extract(buff.value, '$.id')) AS INTEGER),
        CAST(json_extract(buff.value, '$.activator_id') AS INTEGER),
        CAST(COALESCE(json_extract(rank.value, '$'), 0) AS INTEGER),
        json_extract(buff.value, '$.activation_time'),
        COALESCE(json_extract(buff.value, '$.expiry_time'), json_extract(buff.value, '$.expires_at')),
        CASE
          WHEN COALESCE(
            json_extract(buff.value, '$.expiry_time'),
            json_extract(buff.value, '$.expires_at'),
            json_extract(buff.value, '$.duration'),
            json_extract(buff.value, '$.duration_seconds')
          ) IS NOT NULL THEN 1
          ELSE 0
        END,
        buff.value,
        CURRENT_TIMESTAMP
      FROM stfc_ship_build_snapshot s
      JOIN json_each(CASE WHEN json_valid(s.active_buffs_json) THEN s.active_buffs_json ELSE '[]' END) buff
      LEFT JOIN json_each(CASE
        WHEN json_valid(json_extract(buff.value, '$.ranks')) THEN json_extract(buff.value, '$.ranks')
        ELSE '[0]'
      END) rank
      WHERE COALESCE(json_extract(buff.value, '$.buff_id'), json_extract(buff.value, '$.id')) IS NOT NULL
        ${whereSql}
    `).run(...params);
}

function refreshGroupArmadaTables(whereSql = "", params: unknown[] = []) {
    db.prepare(`
      INSERT OR REPLACE INTO stfc_group_armada_participants (
        participant_key,
        event_id,
        battle_id,
        battle_time,
        armada_target_name,
        armada_target_family,
        armada_target_level,
        ship_id,
        side,
        display_name,
        player_id,
        player_name,
        ship_name,
        ship_level,
        hull_id,
        fleet_grade,
        captain_name,
        bridge_crew,
        below_deck_crew,
        rounds,
        attacks_dealt,
        attacks_taken,
        damage_dealt_actual,
        damage_taken_actual,
        shield_damage_dealt,
        hull_damage_dealt,
        shield_damage_taken,
        hull_damage_taken,
        damage_dealt_per_round,
        damage_taken_per_round,
        damage_exchange_ratio,
        avg_overall_mitigation_pct,
        crit_rate_dealt,
        crit_rate_taken,
        hull_repaired,
        hull_repair_per_round,
        net_hull_damage_after_repairs,
        team_damage_dealt_actual,
        team_damage_taken_actual,
        team_hull_repaired,
        damage_share,
        participant_rank_by_damage,
        updated_at
      )
      WITH participant_rows AS (
        SELECT
          s.event_id,
          s.battle_id,
          s.battle_time,
          c.target_name AS armada_target_name,
          c.target_family AS armada_target_family,
          c.target_ship_level AS armada_target_level,
          CAST(s.ship_id AS TEXT) AS ship_id,
          s.side,
          s.display_name,
          s.player_id,
          s.player_name,
          s.ship_name,
          s.ship_level,
          s.hull_id,
          bs.fleet_grade,
          cs.captain_name,
          cs.bridge_crew,
          cs.below_deck_crew,
          CAST(c.rounds AS INTEGER) AS rounds,
          s.attacks_dealt,
          s.attacks_taken,
          s.damage_dealt_actual,
          s.damage_taken_actual,
          s.shield_damage_dealt,
          s.hull_damage_dealt,
          s.shield_damage_taken,
          s.hull_damage_taken,
          s.damage_dealt_actual / NULLIF(CAST(c.rounds AS REAL), 0) AS damage_dealt_per_round,
          s.damage_taken_actual / NULLIF(CAST(c.rounds AS REAL), 0) AS damage_taken_per_round,
          CASE WHEN s.damage_taken_actual > 0 THEN s.damage_dealt_actual / s.damage_taken_actual ELSE NULL END AS damage_exchange_ratio,
          s.avg_overall_mitigation_pct,
          s.crits_dealt / NULLIF(CAST(s.attacks_dealt AS REAL), 0) AS crit_rate_dealt,
          s.crits_taken / NULLIF(CAST(s.attacks_taken AS REAL), 0) AS crit_rate_taken,
          s.hull_repaired,
          s.hull_repaired / NULLIF(CAST(c.rounds AS REAL), 0) AS hull_repair_per_round,
          s.net_hull_damage_after_repairs
        FROM stfc_ship_battle_summary s
        JOIN stfc_battle_context c ON c.event_id = s.event_id
        LEFT JOIN stfc_ship_build_snapshot bs
          ON bs.event_id = s.event_id
         AND bs.ship_id = s.ship_id
         AND bs.side = s.side
        LEFT JOIN stfc_crew_setup_summary cs
          ON cs.event_id = s.event_id
         AND cs.ship_id = s.ship_id
         AND cs.side = s.side
        WHERE (
            c.battle_type = 'armada'
            OR c.encounter_family = 'armada'
            OR lower(COALESCE(c.target_family, '')) LIKE '%armada%'
            OR lower(COALESCE(c.target_ship_name, c.target_name, '')) LIKE '%armada%'
          )
          AND c.solo_or_group = 'group'
          AND s.side = 'initiator'
          AND s.ship_name IS NOT NULL
          ${whereSql}
      ),
      team AS (
        SELECT
          event_id,
          SUM(damage_dealt_actual) AS team_damage_dealt_actual,
          SUM(damage_taken_actual) AS team_damage_taken_actual,
          SUM(hull_repaired) AS team_hull_repaired
        FROM participant_rows
        GROUP BY event_id
      ),
      ranked AS (
        SELECT
          p.*,
          t.team_damage_dealt_actual,
          t.team_damage_taken_actual,
          t.team_hull_repaired,
          p.damage_dealt_actual / NULLIF(t.team_damage_dealt_actual, 0) AS damage_share,
          ROW_NUMBER() OVER (
            PARTITION BY p.event_id
            ORDER BY p.damage_dealt_actual DESC, p.display_name ASC
          ) AS participant_rank_by_damage
        FROM participant_rows p
        JOIN team t ON t.event_id = p.event_id
      )
      SELECT
        CAST(event_id AS TEXT) || ':' || COALESCE(ship_id, '') || ':' || COALESCE(side, ''),
        event_id,
        battle_id,
        battle_time,
        armada_target_name,
        armada_target_family,
        armada_target_level,
        ship_id,
        side,
        display_name,
        player_id,
        player_name,
        ship_name,
        ship_level,
        hull_id,
        fleet_grade,
        captain_name,
        bridge_crew,
        below_deck_crew,
        rounds,
        attacks_dealt,
        attacks_taken,
        damage_dealt_actual,
        damage_taken_actual,
        shield_damage_dealt,
        hull_damage_dealt,
        shield_damage_taken,
        hull_damage_taken,
        damage_dealt_per_round,
        damage_taken_per_round,
        damage_exchange_ratio,
        avg_overall_mitigation_pct,
        crit_rate_dealt,
        crit_rate_taken,
        hull_repaired,
        hull_repair_per_round,
        net_hull_damage_after_repairs,
        team_damage_dealt_actual,
        team_damage_taken_actual,
        team_hull_repaired,
        damage_share,
        participant_rank_by_damage,
        CURRENT_TIMESTAMP
      FROM ranked
    `).run(...params);

    db.prepare(`
      INSERT OR REPLACE INTO stfc_group_armada_summary (
        event_id,
        battle_id,
        battle_time,
        armada_target_name,
        armada_target_family,
        armada_target_level,
        rounds,
        participant_count,
        player_count,
        ship_count,
        team_damage_dealt_actual,
        team_damage_taken_actual,
        team_shield_damage_dealt,
        team_hull_damage_dealt,
        team_shield_damage_taken,
        team_hull_damage_taken,
        team_hull_repaired,
        team_net_hull_damage_after_repairs,
        top_damage_player,
        top_damage_ship,
        top_damage_dealt_actual,
        updated_at
      )
      SELECT
        p.event_id,
        MAX(p.battle_id),
        MAX(p.battle_time),
        MAX(p.armada_target_name),
        MAX(p.armada_target_family),
        MAX(p.armada_target_level),
        MAX(p.rounds),
        COUNT(*) AS participant_count,
        COUNT(DISTINCT COALESCE(p.player_id, p.player_name, p.display_name)) AS player_count,
        COUNT(DISTINCT p.ship_id) AS ship_count,
        SUM(p.damage_dealt_actual),
        SUM(p.damage_taken_actual),
        SUM(p.shield_damage_dealt),
        SUM(p.hull_damage_dealt),
        SUM(p.shield_damage_taken),
        SUM(p.hull_damage_taken),
        SUM(p.hull_repaired),
        SUM(p.net_hull_damage_after_repairs),
        (
          SELECT COALESCE(top.player_name, top.display_name)
          FROM stfc_group_armada_participants top
          WHERE top.event_id = p.event_id
          ORDER BY top.damage_dealt_actual DESC
          LIMIT 1
        ),
        (
          SELECT top.ship_name
          FROM stfc_group_armada_participants top
          WHERE top.event_id = p.event_id
          ORDER BY top.damage_dealt_actual DESC
          LIMIT 1
        ),
        MAX(p.damage_dealt_actual),
        CURRENT_TIMESTAMP
      FROM stfc_group_armada_participants p
      WHERE 1=1
        ${whereSql.replaceAll("s.", "p.").replaceAll("c.", "p.")}
      GROUP BY p.event_id
    `).run(...params);
}

export function populateDerivedTables() {
    db.exec(`
      DELETE FROM parser_state;
      DELETE FROM stfc_recent_ship_builds;
      DELETE FROM stfc_battle_active_modifiers;
      DELETE FROM stfc_group_armada_participants;
      DELETE FROM stfc_group_armada_summary;

      INSERT INTO parser_state (last_pk_id, parser_status, last_heartbeat, last_error, updated_at)
      SELECT
        COALESCE((SELECT MAX(event_id) FROM stfc_parsed_battles), 0),
        CASE
          WHEN (SELECT COUNT(*) FROM stfc_events) = (SELECT COUNT(*) FROM stfc_parsed_battles)
          THEN 'idle'
          ELSE 'needs_parse'
        END,
        CURRENT_TIMESTAMP,
        NULL,
        CURRENT_TIMESTAMP;

      INSERT OR REPLACE INTO stfc_battle_quick_facts (
        event_id,
        battle_time,
        initiator_name,
        target_name,
        initiator_wins,
        rounds,
        attacks,
        total_damage,
        hull_damage,
        shield_damage,
        total_repair,
        crit_rate,
        top_damage_dealer,
        updated_at
      )
      SELECT
        bc.event_id,
        bc.battle_time,
        bc.initiator_name,
        bc.target_name,
        bc.initiator_wins,
        CAST(bms.rounds AS INTEGER),
        CAST(bms.attack_events AS INTEGER),
        bms.actual_damage_taken,
        bms.hull_damage_taken,
        bms.shield_damage_taken,
        bms.total_repair,
        bms.crit_rate,
        (
          SELECT s.display_name
          FROM stfc_ship_battle_summary s
          WHERE s.event_id = bc.event_id
          ORDER BY s.damage_dealt_actual DESC
          LIMIT 1
        ),
        CURRENT_TIMESTAMP
      FROM stfc_battle_context bc
      LEFT JOIN stfc_battle_mcp_summary bms
        ON bms.event_id = bc.event_id;

      INSERT OR IGNORE INTO stfc_battle_tags (event_id, tag)
      SELECT event_id, 'encounter:' || encounter_family
      FROM stfc_battle_context
      WHERE encounter_family IS NOT NULL;

      INSERT OR IGNORE INTO stfc_battle_tags (event_id, tag)
      SELECT event_id, 'target:' || target_family
      FROM stfc_battle_context
      WHERE target_family IS NOT NULL;

      INSERT OR IGNORE INTO stfc_battle_tags (event_id, tag)
      SELECT event_id, 'mode:' || solo_or_group
      FROM stfc_battle_context
      WHERE solo_or_group IS NOT NULL;

      INSERT OR IGNORE INTO stfc_battle_tags (event_id, tag)
      SELECT event_id, 'ship:' || lower(replace(ship_name, ' ', '_'))
      FROM stfc_comparable_battles
      WHERE ship_name IS NOT NULL;
    `);

    upsertRecentShipBuilds();
    refreshBattleActiveModifiers();
    refreshGroupArmadaTables();
}

export function populateDerivedTablesForEvents(eventIds: number[]) {
    const ids = [...new Set(eventIds.map(Number).filter(Number.isFinite))];
    if (!ids.length) return;

    const idsJson = JSON.stringify(ids);
    // Filter aggregate inputs before taking the writer lock, not just their output.
    // Destination tables must remain writable main-schema tables.
    const cleanup = scopeAnalyticsToEvents(db, ids, new Set([
        "stfc_events", "stfc_parsed_battles", "stfc_parsed_events",
        "stfc_parsed_ships", "stfc_parsed_officers", "stfc_parsed_battle_targets",
    ]));
    const refresh = db.transaction(() => {
        db.prepare("DELETE FROM parser_state").run();
        db.prepare(`
          INSERT INTO parser_state (last_pk_id, parser_status, last_heartbeat, last_error, updated_at)
          VALUES (
            COALESCE((SELECT MAX(event_id) FROM main.stfc_parsed_battles), 0),
            'needs_parse',
            CURRENT_TIMESTAMP,
            NULL,
            CURRENT_TIMESTAMP
          )
        `).run();

        db.prepare(`
          INSERT OR REPLACE INTO stfc_battle_quick_facts (
            event_id, battle_time, initiator_name, target_name, initiator_wins,
            rounds, attacks, total_damage, hull_damage, shield_damage,
            total_repair, crit_rate, top_damage_dealer, updated_at
          )
          SELECT
            bc.event_id, bc.battle_time, bc.initiator_name, bc.target_name, bc.initiator_wins,
            CAST(bms.rounds AS INTEGER), CAST(bms.attack_events AS INTEGER),
            bms.actual_damage_taken, bms.hull_damage_taken, bms.shield_damage_taken,
            bms.total_repair, bms.crit_rate,
            (
              SELECT s.display_name
              FROM stfc_ship_battle_summary s
              WHERE s.event_id = bc.event_id
              ORDER BY s.damage_dealt_actual DESC
              LIMIT 1
            ),
            CURRENT_TIMESTAMP
          FROM stfc_battle_context bc
          LEFT JOIN stfc_battle_mcp_summary bms ON bms.event_id = bc.event_id
          WHERE bc.event_id IN (SELECT value FROM json_each(?))
        `).run(idsJson);

        db.prepare(`
          DELETE FROM stfc_battle_tags
          WHERE event_id IN (SELECT value FROM json_each(?))
        `).run(idsJson);

        db.prepare(`
          DELETE FROM stfc_recent_ship_builds
          WHERE event_id IN (SELECT value FROM json_each(?))
        `).run(idsJson);

        db.prepare(`
          DELETE FROM stfc_battle_active_modifiers
          WHERE event_id IN (SELECT value FROM json_each(?))
        `).run(idsJson);

        db.prepare(`
          DELETE FROM stfc_group_armada_participants
          WHERE event_id IN (SELECT value FROM json_each(?))
        `).run(idsJson);

        db.prepare(`
          DELETE FROM stfc_group_armada_summary
          WHERE event_id IN (SELECT value FROM json_each(?))
        `).run(idsJson);

        upsertRecentShipBuilds("AND event_id IN (SELECT value FROM json_each(?))", [idsJson]);
        refreshBattleActiveModifiers("AND s.event_id IN (SELECT value FROM json_each(?))", [idsJson]);
        refreshGroupArmadaTables("AND s.event_id IN (SELECT value FROM json_each(?))", [idsJson]);

        for (const sql of [
            `SELECT event_id, 'encounter:' || encounter_family AS tag
             FROM stfc_battle_context WHERE encounter_family IS NOT NULL`,
            `SELECT event_id, 'target:' || target_family AS tag
             FROM stfc_battle_context WHERE target_family IS NOT NULL`,
            `SELECT event_id, 'mode:' || solo_or_group AS tag
             FROM stfc_battle_context WHERE solo_or_group IS NOT NULL`,
            `SELECT event_id, 'ship:' || lower(replace(ship_name, ' ', '_')) AS tag
             FROM stfc_comparable_battles WHERE ship_name IS NOT NULL`,
        ]) {
            db.prepare(`
              INSERT OR IGNORE INTO stfc_battle_tags (event_id, tag)
              ${sql}
              AND event_id IN (SELECT value FROM json_each(?))
            `).run(idsJson);
        }
    });

    try {
        refresh.immediate();
    } finally {
        cleanup();
    }
}

function seedMechanicsKnowledge() {
    const upsertSource = db.prepare(`
        INSERT INTO stfc_mechanics_sources (source_id, title, url, publisher, source_type, notes)
        VALUES (@source_id, @title, @url, @publisher, @source_type, @notes)
        ON CONFLICT(source_id) DO UPDATE SET
            title = excluded.title,
            url = excluded.url,
            publisher = excluded.publisher,
            source_type = excluded.source_type,
            notes = excluded.notes,
            updated_at = CURRENT_TIMESTAMP
    `);

    const upsertRule = db.prepare(`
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
    `);

    const upsertCrew = db.prepare(`
        INSERT INTO stfc_recommended_crews (
            crew_id, encounter_type, applies_to, ship_requirement, captain, officer_1, officer_2,
            below_deck, purpose, source_id, confidence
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
    `);

    const upsertStatSource = db.prepare(`
        INSERT INTO stfc_stat_sources (
            stat_source_id, stat_name, source_name, scope, applies_to, ships, rule_text, source_id, confidence
        ) VALUES (
            @stat_source_id, @stat_name, @source_name, @scope, @applies_to, @ships, @rule_text,
            @source_id, @confidence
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
    `);

    const upsertProfile = db.prepare(`
        INSERT INTO stfc_expectation_profiles (
            profile_id, encounter_type, applies_to, required_context, key_stats, useful_metrics,
            warning_signals, expectation_text, source_ids, confidence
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
    `);

    const tx = db.transaction(() => {
        for (const source of [
            {
                source_id: "scopely_armadas",
                title: "For Armadas",
                url: "https://scopely.helpshift.com/hc/en/19-star-trek-fleet-command/faq/7088-for-armadas/",
                publisher: "Scopely Help Center",
                source_type: "official",
                notes: "Armada crew/debuff guidance and loot notes.",
            },
            {
                source_id: "scopely_mining",
                title: "For Mining",
                url: "https://scopely.helpshift.com/hc/en/19-star-trek-fleet-command/faq/7090-for-mining/",
                publisher: "Scopely Help Center",
                source_type: "official",
                notes: "Mining ships, mining speed, and cargo guidance.",
            },
            {
                source_id: "scopely_pve",
                title: "For PvE",
                url: "https://scopely.helpshift.com/hc/en/19-star-trek-fleet-command/faq/7093-for-pve/",
                publisher: "Scopely Help Center",
                source_type: "official",
                notes: "PvE hostile crew and ship guidance.",
            },
            {
                source_id: "punkndrublic_game_mechanics",
                title: "STFC Toolbox Game Mechanics",
                url: "https://toolbox.punkndrublic.us/game-mechanics",
                publisher: "Punkndrublic Toolbox",
                source_type: "community_tool",
                notes: "Local mechanics reference used with battlelog data.",
            },
            {
                source_id: "user_critical_mitigation_2026_04_29",
                title: "Critical Mitigation Notes",
                url: null,
                publisher: "User supplied",
                source_type: "operator_note",
                notes: "Critical Mitigation sources and scopes supplied during MCP buildout.",
            },
        ]) upsertSource.run(source);

        for (const rule of [
            {
                rule_id: "armada_debuff_one_player",
                encounter_type: "armada",
                applies_to: "all_armadas",
                rule_kind: "stacking",
                rule_text: "Debuff officers such as Hull Breach, Burning, and Critical Hit Chance Reduction should be coordinated; multiple copies do not stack for better results.",
                priority: 10,
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                rule_id: "armada_hull_breach_allies",
                encounter_type: "armada",
                applies_to: "all_armadas",
                rule_kind: "debuff",
                rule_text: "Hull Breach on an Armada increases critical hit damage for player ships participating in the Armada.",
                priority: 20,
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                rule_id: "armada_burning_hull_percent",
                encounter_type: "armada",
                applies_to: "all_armadas",
                rule_kind: "debuff",
                rule_text: "Burning reduces Armada hull health by 1% per round while applied.",
                priority: 20,
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                rule_id: "armada_self_buffs_only_self",
                encounter_type: "armada",
                applies_to: "all_armadas",
                rule_kind: "buff_scope",
                rule_text: "Self buffs such as Morale, Shield Regen, and Increased Self Crit Chance apply only to the player using them.",
                priority: 30,
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                rule_id: "pve_energy_counter",
                encounter_type: "pve",
                applies_to: "energy_weapon_hostiles",
                rule_kind: "crew_counter",
                rule_text: "For generic PvE against energy weapon hostiles at lower and mid levels, Chen-style hostile damage reduction crews are expected.",
                priority: 10,
                source_id: "scopely_pve",
                confidence: 1,
            },
            {
                rule_id: "pve_kinetic_counter",
                encounter_type: "pve",
                applies_to: "kinetic_weapon_hostiles",
                rule_kind: "crew_counter",
                rule_text: "For generic PvE against kinetic weapon hostiles at lower and mid levels, T'Laan or Cath-style hostile damage reduction crews are expected.",
                priority: 10,
                source_id: "scopely_pve",
                confidence: 1,
            },
            {
                rule_id: "pve_swn_match_ship_type",
                encounter_type: "pve",
                applies_to: "snw_hostile_crews",
                rule_kind: "ship_triangle",
                rule_text: "SNW Pike hostile crews should swap the SNW bridge officer based on opponent ship type and your ship type.",
                priority: 20,
                source_id: "scopely_pve",
                confidence: 1,
            },
            {
                rule_id: "academy_drone_critical_mitigation_required",
                encounter_type: "pve",
                applies_to: "academy_drone_hostiles",
                rule_kind: "required_stat",
                rule_text: "Academy Drone hostiles have high critical damage output; Critical Mitigation is essential for survival and efficiency.",
                priority: 5,
                source_id: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
            {
                rule_id: "duo_wave_defense_critical_mitigation",
                encounter_type: "wave_defense",
                applies_to: "duo_wave_defense",
                rule_kind: "required_stat",
                rule_text: "Critical Mitigation is a key build requirement for Duo Wave Defense encounters.",
                priority: 5,
                source_id: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
            {
                rule_id: "mining_needs_resource_context",
                encounter_type: "mining",
                applies_to: "all_mining",
                rule_kind: "context_required",
                rule_text: "Mining expectations require resource type, survey ship, cargo goal, protected cargo needs, and mining speed source context; combat battle metrics are not enough.",
                priority: 10,
                source_id: "scopely_mining",
                confidence: 1,
            },
        ]) upsertRule.run(rule);

        for (const crew of [
            {
                crew_id: "pve_energy_pmc_chen",
                encounter_type: "pve",
                applies_to: "energy_weapon_hostiles",
                ship_requirement: "any",
                captain: "Pike or Picard/Cadet Uhura/Next Gen La Forge variants",
                officer_1: "Moreau/Beverly/Cadet McCoy/Next Gen Crusher",
                officer_2: "Chen",
                below_deck: null,
                purpose: "Reduce hostile energy weapon damage.",
                source_id: "scopely_pve",
                confidence: 1,
            },
            {
                crew_id: "pve_kinetic_pmc_tlaan_cath",
                encounter_type: "pve",
                applies_to: "kinetic_weapon_hostiles",
                ship_requirement: "any",
                captain: "Pike or Picard/Cadet Uhura/Next Gen La Forge variants",
                officer_1: "Moreau/Beverly/Cadet McCoy/Next Gen Crusher",
                officer_2: "T'Laan or Cath",
                below_deck: null,
                purpose: "Reduce hostile kinetic weapon damage.",
                source_id: "scopely_pve",
                confidence: 1,
            },
            {
                crew_id: "armada_generic_5_6_khan",
                encounter_type: "armada",
                applies_to: "generic_armada",
                ship_requirement: "any",
                captain: "Five of Eleven",
                officer_1: "Six of Eleven",
                officer_2: "Khan",
                below_deck: null,
                purpose: "Generic Armada damage crew.",
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                crew_id: "armada_debuff_hull_breach",
                encounter_type: "armada",
                applies_to: "one_participant_debuff",
                ship_requirement: "any",
                captain: "Gorkon or Lorca",
                officer_1: null,
                officer_2: null,
                below_deck: null,
                purpose: "Provide Hull Breach once for the Armada group.",
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                crew_id: "armada_debuff_burning",
                encounter_type: "armada",
                applies_to: "one_participant_debuff",
                ship_requirement: "any",
                captain: "Nero or Georgiou",
                officer_1: null,
                officer_2: null,
                below_deck: "Neelix can support Burning in some Armada guidance.",
                purpose: "Provide Burning once for Armada hull percent damage.",
                source_id: "scopely_armadas",
                confidence: 1,
            },
            {
                crew_id: "mining_overall_speed",
                encounter_type: "mining",
                applies_to: "overall_mining_speed",
                ship_requirement: "survey/miner",
                captain: "Elea Makinen, Fess, or other mining speed captain as appropriate",
                officer_1: "Arrock, Quark, Ten of Eleven, Dixon Hill, or speed officer",
                officer_2: "Resource/synergy officer",
                below_deck: "Dixon Hill or relevant below-deck mining officer",
                purpose: "Increase overall mining speed.",
                source_id: "scopely_mining",
                confidence: 1,
            },
        ]) upsertCrew.run(crew);

        for (const statSource of [
            {
                stat_source_id: "critical_mitigation_remote_campus",
                stat_name: "critical_mitigation",
                source_name: "Starfleet Academy: Remote Campus",
                scope: "academy_drone_hostiles",
                applies_to: "Academy Drone Hostiles; especially Duo Wave Defense",
                ships: null,
                rule_text: "Primary source of Critical Mitigation against Academy Drone Hostiles; especially effective against Academy Drone hostiles.",
                source_id: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
            {
                stat_source_id: "critical_mitigation_programmable_matter_beam",
                stat_name: "critical_mitigation",
                source_name: "Programmable Matter Beam Projectile",
                scope: "pvp",
                applies_to: "Unrestricted Critical Mitigation in PvP",
                ships: null,
                rule_text: "Provides unrestricted Critical Mitigation in PvP.",
                source_id: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
            {
                stat_source_id: "critical_mitigation_simulacrum_refits",
                stat_name: "critical_mitigation",
                source_name: "Simulacrum Refits",
                scope: "pvp,academy_training_drones",
                applies_to: "Ship-specific Critical Mitigation",
                ships: "Epic G6 FKR ships; Uncommon G7 FKR ships; U.S.S. Vengeance",
                rule_text: "Grants ship-specific Critical Mitigation and applies in both PvP and against Academy Training Drones.",
                source_id: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
        ]) upsertStatSource.run(statSource);

        for (const profile of [
            {
                profile_id: "pve_energy_weapon_hostiles",
                encounter_type: "pve",
                applies_to: "energy_weapon_hostiles",
                required_context: "hostile_family,target_level,target_ship_type,weapon_profile,player_ship,crew",
                key_stats: "player_damage_taken_actual,player_shield_damage_taken,player_hull_damage_taken,player_avg_overall_mitigation_pct,player_crit_rate_dealt,rounds_survived",
                useful_metrics: "damage_taken_per_round,repair_per_round,hostile_damage_reduction_crew_present",
                warning_signals: "high hull damage early,low rounds survived,no Chen-style counter,repair not offsetting hull loss",
                expectation_text: "Expect an energy-counter hostile crew and enough mitigation/repair to keep hull loss efficient. Judge from actual battle damage, not power alone.",
                source_ids: "scopely_pve",
                confidence: 1,
            },
            {
                profile_id: "pve_kinetic_weapon_hostiles",
                encounter_type: "pve",
                applies_to: "kinetic_weapon_hostiles",
                required_context: "hostile_family,target_level,target_ship_type,weapon_profile,player_ship,crew",
                key_stats: "player_damage_taken_actual,player_shield_damage_taken,player_hull_damage_taken,player_avg_overall_mitigation_pct,player_crit_rate_dealt,rounds_survived",
                useful_metrics: "damage_taken_per_round,repair_per_round,hostile_damage_reduction_crew_present",
                warning_signals: "high hull damage early,no T'Laan/Cath-style counter,low mitigation,repair not offsetting hull loss",
                expectation_text: "Expect a kinetic-counter hostile crew and judge efficiency from observed damage taken per round and hull loss.",
                source_ids: "scopely_pve",
                confidence: 1,
            },
            {
                profile_id: "pve_academy_drone_hostiles",
                encounter_type: "pve",
                applies_to: "academy_drone_hostiles",
                required_context: "hostile_family,target_level,crit_rate,crit_damage_taken,critical_mitigation_sources,player_ship,crew",
                key_stats: "crit_rate,player_crits_taken,player_damage_taken_actual,player_hull_damage_taken,player_avg_overall_mitigation_pct,rounds_survived",
                useful_metrics: "critical_mitigation_coverage,crit_damage_share,repair_per_round,net_hull_damage_after_repairs",
                warning_signals: "high crit rate plus high hull loss,missing Critical Mitigation source,short survival,repairs overwhelmed by crit damage",
                expectation_text: "For Academy Drone Hostiles, Critical Mitigation should be treated as a build requirement. If crits dominate damage and Critical Mitigation is missing, do not blame generic mitigation first.",
                source_ids: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
            {
                profile_id: "armada_generic",
                encounter_type: "armada",
                applies_to: "generic_armada",
                required_context: "armada_type,participants,each_player_crew,debuff_assignments,ship_power,rounds",
                key_stats: "damage_dealt_actual,crit_rate,hull_breach_present,burning_present,rounds,participant_ship_power",
                useful_metrics: "debuff_coverage,duplicate_debuffs,damage_share,loot_multiplier_sources",
                warning_signals: "duplicate debuff officers,no Hull Breach where crit build depends on it,no Burning on long armada,low damage share",
                expectation_text: "Armada expectations depend on group role. One participant should cover shared debuffs while others maximize damage and loot as appropriate.",
                source_ids: "scopely_armadas",
                confidence: 1,
            },
            {
                profile_id: "mining_general",
                encounter_type: "mining",
                applies_to: "all_mining",
                required_context: "resource_type,miner_ship,protected_cargo_goal,total_cargo_goal,mining_speed_sources,node_type",
                key_stats: "mining_speed_bonus,cargo_size,protected_cargo,ship_specialization",
                useful_metrics: "time_to_fill,cargo_over_protected,resource_specialization_match",
                warning_signals: "wrong survey ship for resource,no speed officer,no cargo/protected cargo plan,combat metrics used for mining judgment",
                expectation_text: "Mining recommendations need resource and cargo goals. Battlelog combat stats should not be used as the primary evidence for mining expectations.",
                source_ids: "scopely_mining",
                confidence: 1,
            },
            {
                profile_id: "pvp_critical_mitigation",
                encounter_type: "pvp",
                applies_to: "critical_damage_builds",
                required_context: "opponent_crit_rate,opponent_crit_damage,critical_mitigation_sources,player_ship,refits,projectiles",
                key_stats: "player_crits_taken,crit_rate,player_hull_damage_taken,player_damage_taken_actual,rounds_survived",
                useful_metrics: "critical_mitigation_coverage,crit_damage_share,net_hull_damage_after_repairs",
                warning_signals: "high crit damage with no Programmable Matter Beam Projectile or applicable Simulacrum Refit,short survival,repair overwhelmed",
                expectation_text: "Against PvP critical damage builds, Critical Mitigation sources should be checked before making generic crew or mitigation conclusions.",
                source_ids: "user_critical_mitigation_2026_04_29",
                confidence: 0.9,
            },
        ]) upsertProfile.run(profile);
    });

    tx();
}

/**
 * Atomic parser save for callers that already have battle, ship, officer, target,
 * and parsed-event rows prepared. Child rows are linked by stfc_events.id via
 * event_id, not by the autoincrement stfc_parsed_battles.id.
 */
export const saveParsedBattle = db.transaction((
    sourceEventId: number,
    battle: any,
    ships: any[] = [],
    officers: any[] = [],
    targets: any[] = [],
    parsedEvents: any[] = []
) => {
    const sourceEvent = getSourceEvent(sourceEventId);
    if (!sourceEvent) {
        throw new Error(`Cannot save parsed battle. stfc_events.id=${sourceEventId} does not exist.`);
    }

    db.prepare(`DELETE FROM stfc_battle_hostile_matches WHERE event_id = ?`).run(sourceEventId);
    db.prepare(`DELETE FROM stfc_hostile_rep_gains WHERE event_id = ?`).run(sourceEventId);
    db.prepare(`DELETE FROM stfc_parsed_battle_targets WHERE event_id = ?`).run(sourceEventId);
    db.prepare(`DELETE FROM stfc_parsed_events WHERE event_id = ?`).run(sourceEventId);
    db.prepare(`DELETE FROM stfc_parsed_officers WHERE event_id = ?`).run(sourceEventId);
    db.prepare(`DELETE FROM stfc_parsed_ships WHERE event_id = ?`).run(sourceEventId);
    db.prepare(`DELETE FROM stfc_parsed_battles WHERE event_id = ?`).run(sourceEventId);

    const insertBattle = db.prepare(`
        INSERT INTO stfc_parsed_battles (
            event_id,
            battle_id,
            battle_time,
            initiator_id,
            target_id,
            initiator_wins,
            parsed_json,
            raw_json,
            parse_error,
            parse_version,
            summary_text,
            export_text,
            sections_json,
            analysis_json,
            battle_log_len,
            rounds,
            sub_rounds,
            attacks
        ) VALUES (
            @event_id,
            @battle_id,
            @battle_time,
            @initiator_id,
            @target_id,
            @initiator_wins,
            @parsed_json,
            @raw_json,
            @parse_error,
            @parse_version,
            @summary_text,
            @export_text,
            @sections_json,
            @analysis_json,
            @battle_log_len,
            @rounds,
            @sub_rounds,
            @attacks
        )
    `);

    insertBattle.run({
        event_id: sourceEventId,
        battle_id: battle.battle_id ?? battle.id ?? sourceEventId,
        battle_time: battle.battle_time ?? battle.timestamp ?? null,
        initiator_id: battle.initiator_id ?? null,
        target_id: battle.target_id ?? null,
        initiator_wins: battle.initiator_wins ? 1 : 0,
        parsed_json: JSON.stringify(battle.parsed_json ?? battle),
        raw_json: battle.raw_json ?? sourceEvent.raw_json ?? null,
        parse_error: battle.parse_error ?? null,
        parse_version: battle.parse_version ?? PARSE_VERSION,
        summary_text: battle.summary_text ?? battle.summary ?? null,
        export_text: battle.export_text ?? null,
        sections_json: battle.sections_json ? JSON.stringify(battle.sections_json) : null,
        analysis_json: battle.analysis_json ? JSON.stringify(battle.analysis_json) : null,
        battle_log_len: battle.battle_log_len ?? null,
        rounds: battle.rounds ?? null,
        sub_rounds: battle.sub_rounds ?? null,
        attacks: battle.attacks ?? null,
    });

    const insertShip = db.prepare(`
        INSERT INTO stfc_parsed_ships (
            event_id,
            ship_id,
            player_id,
            side,
            ship_index,
            display_name,
            ship_name,
            ship_level,
            hull_id,
            initial_hhp,
            final_hhp,
            max_hhp,
            initial_shp,
            final_shp,
            max_shp,
            officers_json
        ) VALUES (
            @event_id,
            @ship_id,
            @player_id,
            @side,
            @ship_index,
            @display_name,
            @ship_name,
            @ship_level,
            @hull_id,
            @initial_hhp,
            @final_hhp,
            @max_hhp,
            @initial_shp,
            @final_shp,
            @max_shp,
            @officers_json
        )
    `);

    for (const ship of ships) {
        insertShip.run({
            event_id: sourceEventId,
            ship_id: ship.ship_id ?? ship.id ?? null,
            player_id: ship.player_id ?? null,
            side: ship.side ?? null,
            ship_index: ship.ship_index ?? ship.index ?? null,
            display_name: ship.display_name ?? ship.name ?? ship.player_name ?? null,
            ship_name: ship.ship_name ?? null,
            ship_level: ship.ship_level ?? ship.level ?? null,
            hull_id: ship.hull_id ?? null,
            initial_hhp: ship.initial_hhp ?? null,
            final_hhp: ship.final_hhp ?? null,
            max_hhp: ship.max_hhp ?? null,
            initial_shp: ship.initial_shp ?? null,
            final_shp: ship.final_shp ?? null,
            max_shp: ship.max_shp ?? null,
            officers_json: JSON.stringify(ship.officers ?? []),
        });
    }

    const insertTarget = db.prepare(`
        INSERT OR REPLACE INTO stfc_parsed_battle_targets (
            event_id,
            side,
            ship_index,
            ship_id,
            fleet_id,
            player_id,
            display_name,
            parsed_name,
            parsed_name_with_level,
            parsed_level,
            hull_id,
            loca_id,
            target_family,
            source,
            raw_json,
            updated_at
        ) VALUES (
            @event_id,
            @side,
            @ship_index,
            @ship_id,
            @fleet_id,
            @player_id,
            @display_name,
            @parsed_name,
            @parsed_name_with_level,
            @parsed_level,
            @hull_id,
            @loca_id,
            @target_family,
            @source,
            @raw_json,
            CURRENT_TIMESTAMP
        )
    `);

    for (const target of targets) {
        insertTarget.run({
            event_id: sourceEventId,
            side: target.side ?? "target",
            ship_index: target.ship_index ?? 1,
            ship_id: target.ship_id ?? null,
            fleet_id: target.fleet_id ?? null,
            player_id: target.player_id ?? null,
            display_name: target.display_name ?? null,
            parsed_name: target.parsed_name ?? null,
            parsed_name_with_level: target.parsed_name_with_level ?? null,
            parsed_level: target.parsed_level ?? target.level ?? null,
            hull_id: target.hull_id ?? null,
            loca_id: target.loca_id ?? null,
            target_family: target.target_family ?? null,
            source: target.source ?? "frontend_parser",
            raw_json: JSON.stringify(target.raw_json ?? target),
        });
    }

    const insertOfficer = db.prepare(`
        INSERT INTO stfc_parsed_officers (
            event_id,
            ship_id,
            player_id,
            side,
            fleet_key,
            officer_id,
            officer_name,
            officer_rank,
            officer_level,
            level,
            rank,
            slot_index,
            is_captain,
            is_bridge
        ) VALUES (
            @event_id,
            @ship_id,
            @player_id,
            @side,
            @fleet_key,
            @officer_id,
            @officer_name,
            @officer_rank,
            @officer_level,
            @level,
            @rank,
            @slot_index,
            @is_captain,
            @is_bridge
        )
    `);

    for (const off of officers) {
        const slotIndex = off.slot_index ?? null;
        const isCaptain = off.is_captain ? 1 : slotIndex === 1 ? 1 : 0;
        const isBridge = off.is_bridge ? 1 : slotIndex !== null && slotIndex <= 3 ? 1 : 0;
        insertOfficer.run({
            event_id: sourceEventId,
            ship_id: off.ship_id ?? null,
            player_id: off.player_id ?? null,
            side: off.side ?? null,
            fleet_key: off.fleet_key ?? null,
            officer_id: off.officer_id ?? off.id ?? null,
            officer_name: off.officer_name ?? off.name ?? null,
            officer_rank: off.officer_rank ?? off.rank ?? null,
            officer_level: off.officer_level ?? off.level ?? null,
            level: off.level ?? off.officer_level ?? null,
            rank: off.rank ?? off.officer_rank ?? null,
            slot_index: slotIndex,
            is_captain: isCaptain,
            is_bridge: isBridge,
        });
    }

    const insertParsedEvent = db.prepare(`
        INSERT INTO stfc_parsed_events (
            event_id,
            round_num,
            subround_num,
            event_index,
            subject,
            verb,
            object_id,
            weapon_id,
            value,
            damage_std,
            damage_std_mitigated,
            damage_iso,
            damage_iso_mitigated,
            damage_apex_mitigated,
            damage_polaron,
            damage_polaron_mitigated,
            damage_infusion,
            damage_infusion_mitigated,
            damage_to_shp,
            damage_to_hhp,
            crit,
            subject_name,
            object_name,
            weapon_name,
            officer_id,
            officer_name,
            ability_id,
            ability_name,
            event_text
        ) VALUES (
            @event_id,
            @round_num,
            @subround_num,
            @event_index,
            @subject,
            @verb,
            @object_id,
            @weapon_id,
            @value,
            @damage_std,
            @damage_std_mitigated,
            @damage_iso,
            @damage_iso_mitigated,
            @damage_apex_mitigated,
            @damage_polaron,
            @damage_polaron_mitigated,
            @damage_infusion,
            @damage_infusion_mitigated,
            @damage_to_shp,
            @damage_to_hhp,
            @crit,
            @subject_name,
            @object_name,
            @weapon_name,
            @officer_id,
            @officer_name,
            @ability_id,
            @ability_name,
            @event_text
        )
    `);

    for (const event of parsedEvents) {
        insertParsedEvent.run({
            event_id: sourceEventId,
            round_num: event.round_num ?? event.round ?? null,
            subround_num: event.subround_num ?? event.subround ?? null,
            event_index: event.event_index ?? event.index ?? null,
            subject: event.subject ?? event.subject_id ?? null,
            verb: event.verb ?? event.type ?? null,
            object_id: event.object_id ?? event.object ?? null,
            weapon_id: event.weapon_id ?? event.weapon ?? null,
            value: event.value ?? null,
            damage_std: event.damage_std ?? null,
            damage_std_mitigated: event.damage_std_mitigated ?? null,
            damage_iso: event.damage_iso ?? null,
            damage_iso_mitigated: event.damage_iso_mitigated ?? null,
            damage_apex_mitigated: event.damage_apex_mitigated ?? null,
            damage_polaron: event.damage_polaron ?? null,
            damage_polaron_mitigated: event.damage_polaron_mitigated ?? null,
            damage_infusion: event.damage_infusion ?? null,
            damage_infusion_mitigated: event.damage_infusion_mitigated ?? null,
            damage_to_shp: event.damage_to_shp ?? null,
            damage_to_hhp: event.damage_to_hhp ?? null,
            crit: event.crit ? 1 : 0,
            subject_name: event.subject_name ?? null,
            object_name: event.object_name ?? null,
            weapon_name: event.weapon_name ?? null,
            officer_id: event.officer_id ?? null,
            officer_name: event.officer_name ?? null,
            ability_id: event.ability_id ?? null,
            ability_name: event.ability_name ?? null,
            event_text: event.event_text ?? event.text ?? null,
        });
    }

    populateDerivedTablesForEvents([sourceEventId]);
});

/**
 * Data Retrieval Methods for API/MCP Server
 */
export function getRecentParsedBattles(limit = 1) {
    return db.prepare(`
        SELECT 
            id, 
            battle_id, 
            battle_time, 
            initiator_id, 
            target_id, 
            parsed_at,
            parse_error
        FROM stfc_parsed_battles
        ORDER BY id DESC
        LIMIT ?
    `).all(limit);
}
export function getBattleOfficers(id: number) {
    return db.prepare(`
        SELECT * FROM stfc_parsed_officers 
        WHERE id = ? 
        ORDER BY side, slot_index
    `).all(id);
}

export function getParsedBattle(id: number) {
    return db.prepare(`SELECT * FROM stfc_parsed_battles WHERE id = ?`).get(id) as any;
}

export function getParsedBattleByBattleId(battleId: string | number) {
    return db.prepare(`SELECT * FROM stfc_parsed_battles WHERE battle_id = ? LIMIT 1`).get(battleId) as any;
}

export type SourceEventRow = { id: number; raw_json: string | null };

export function getRawLogsForProcessing(limit = 1) {
    return db.prepare(`
        SELECT id, raw_json 
        FROM stfc_events 
        WHERE id NOT IN (SELECT id FROM stfc_parsed_battles)
        LIMIT ?
    `).all(limit);
}
export function getUnparsedEvents(limit = 300) {
    return db.prepare(`
        SELECT e.*
        FROM stfc_events e
        LEFT JOIN stfc_parsed_battles pb
          ON pb.id = e.id
        WHERE pb.id IS NULL
           OR pb.parse_version IS NULL
           OR pb.parse_version != ?
        ORDER BY e.id ASC
        LIMIT ?
    `).all(PARSE_VERSION, limit) as SourceEventRow[];
}

/**
 * Retrieve a single source event row by event id
 @param id - numeric id of the source event in stfc_events
 @returns SourceEventRow or undefined if not found
 */




export function getBattleAnalysis(id: number) {
    const stmt = db.prepare(`
        SELECT id, battle_id, summary_text, analysis_json, created_at
        FROM stfc_battle_analysis WHERE id = ?
    `);
    const row = stmt.get(id) as any;
    if (!row) return undefined;

    // Standardize: The DB layer returns a ready-to-use Object
    return {
        ...row,
        analysis_json: typeof row.analysis_json === 'string'
            ? JSON.parse(row.analysis_json)
            : row.analysis_json
    };
}

export function getBattleAnalysisByBattleId(battleId: string | number) {
    const stmt = db.prepare(`
        SELECT id, battle_id, summary_text, analysis_json, created_at
        FROM stfc_battle_analysis 
        WHERE CAST(battle_id AS TEXT) = ? 
        LIMIT 1
    `);
    const row = stmt.get(String(battleId)) as any;
    if (!row) return undefined;

    return {
        ...row,
        analysis_json: typeof row.analysis_json === 'string'
            ? JSON.parse(row.analysis_json)
            : row.analysis_json
    };
}
export function getSourceEvent(targetId: number) {
    // We use "id" here because that is the name of your PRIMARY KEY
    const stmt = db.prepare(`
        SELECT id, raw_json FROM stfc_events WHERE id = ?
    `);
    return stmt.get(targetId) as SourceEventRow | undefined;
}
