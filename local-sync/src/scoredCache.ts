import Database from "better-sqlite3";
import { scopeAnalyticsToEvents } from "../../mcp-server/src/analyticsScope";

export const SCORE_CACHE = "stfc_crew_scored_cache_v1";
export const SCORE_STATE = "stfc_crew_scored_cache_state_v1";
const REVISIONS = "stfc_crew_scored_revisions_v1";
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

export function missingScoreEvents(db: Database.Database, ids: number[]) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(SCORE_STATE))
    return ids;
  const done = new Set(
    (
      db
        .prepare(
          `SELECT event_id FROM main.${SCORE_STATE}
        WHERE event_id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(ids)) as { event_id: number }[]
    ).map((row) => row.event_id),
  );
  return ids.filter((id) => !done.has(id));
}

function ensureCache(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${SCORE_CACHE} AS SELECT * FROM stfc_encounter_scored_battles WHERE 0;
        CREATE INDEX IF NOT EXISTS idx_crew_scored_event_v1 ON ${SCORE_CACHE}(event_id);
        CREATE INDEX IF NOT EXISTS idx_crew_scored_time_v1 ON ${SCORE_CACHE}(battle_time,event_id);
        CREATE INDEX IF NOT EXISTS idx_crew_scored_player_v1 ON ${SCORE_CACHE}(player_id,battle_time);
        CREATE TABLE IF NOT EXISTS ${SCORE_STATE}(event_id INTEGER PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS ${REVISIONS}(event_id INTEGER PRIMARY KEY,revision INTEGER NOT NULL);`);
  for (const [action, ref] of [
    ["INSERT", "NEW"],
    ["UPDATE", "NEW"],
    ["DELETE", "OLD"],
  ]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS crew_scored_${action.toLowerCase()}_v1 AFTER ${action} ON stfc_parsed_battles BEGIN
            INSERT INTO ${REVISIONS} VALUES(${ref}.event_id,1) ON CONFLICT(event_id) DO UPDATE SET revision=revision+1;
            DELETE FROM ${SCORE_CACHE} WHERE event_id=${ref}.event_id;
            DELETE FROM ${SCORE_STATE} WHERE event_id=${ref}.event_id; END;`);
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS crew_scored_source_update_v1 AFTER UPDATE OF raw_json ON stfc_events BEGIN
        INSERT INTO ${REVISIONS} VALUES(NEW.id,1) ON CONFLICT(event_id) DO UPDATE SET revision=revision+1;
        DELETE FROM ${SCORE_CACHE} WHERE event_id=NEW.id;
        DELETE FROM ${SCORE_STATE} WHERE event_id=NEW.id; END;`);
}

export function refreshScoreCache(db: Database.Database, path: string, eventIds: number[]) {
  ensureCache(db);
  const ids = missingScoreEvents(db, [...new Set(eventIds)]);
  const columns = (db.prepare(`PRAGMA table_info(${SCORE_CACHE})`).all() as { name: string }[]).map(
    (row) => row.name,
  );
  const insert = db.prepare(
    `INSERT INTO ${SCORE_CACHE} (${columns.map(quote).join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
  );
  const revision = db.prepare(`SELECT revision FROM ${REVISIONS} WHERE event_id=?`);
  let refreshed = 0;
  for (let index = 0; index < ids.length; index += 32) {
    const batch = ids.slice(index, index + 32);
    const read = new Database(path, { readonly: true, fileMustExist: true, timeout: 500 });
    let rows: any[] = [],
      versions = new Map<number, number>();
    try {
      read.transaction(() => {
        versions = new Map(
          (
            read
              .prepare(
                `SELECT event_id,revision FROM main.${REVISIONS}
                    WHERE event_id IN (SELECT value FROM json_each(?))`,
              )
              .all(JSON.stringify(batch)) as any[]
          ).map((row) => [row.event_id, row.revision]),
        );
        scopeAnalyticsToEvents(read, batch);
        rows = read.prepare("SELECT * FROM stfc_encounter_scored_battles").all();
      })();
    } finally {
      read.close();
    }
    db.transaction(() => {
      const valid = new Set(
        batch.filter(
          (id) => ((revision.get(id) as any)?.revision ?? 0) === (versions.get(id) ?? 0),
        ),
      );
      for (const id of valid) db.prepare(`DELETE FROM ${SCORE_CACHE} WHERE event_id=?`).run(id);
      for (const row of rows)
        if (valid.has(row.event_id)) insert.run(...columns.map((name) => row[name] ?? null));
      const mark = db.prepare(`INSERT OR IGNORE INTO ${SCORE_STATE} VALUES(?)`);
      for (const id of valid) mark.run(id);
      refreshed += valid.size;
    }).immediate();
  }
  return { refreshed };
}
