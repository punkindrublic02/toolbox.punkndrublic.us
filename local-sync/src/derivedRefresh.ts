import type Database from "better-sqlite3";

export function installDerivedInvalidation(db: Database.Database) {
  // The existing quick-fact row is the completion marker. Rollback restores it
  // if a reparse fails; no separate queue or replacement tables are needed.
  for (const action of ["INSERT", "UPDATE", "DELETE"]) {
    const ref = action === "DELETE" ? "OLD" : "NEW";
    db.exec(`CREATE TRIGGER IF NOT EXISTS derived_dirty_${action.toLowerCase()}_v1
      AFTER ${action} ON stfc_parsed_battles BEGIN
        DELETE FROM stfc_battle_quick_facts WHERE event_id=${ref}.event_id;
        DELETE FROM stfc_recent_ship_builds WHERE event_id=${ref}.event_id;
      END`);
  }
}

export class DerivedRefreshCandidates {
  private cursor = 0;
  constructor(
    private readonly db: Database.Database,
    private readonly window = 128,
  ) {}

  next(limit: number) {
    const scored = !!this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='stfc_crew_scored_cache_state_v1'")
      .get();
    const window = this.db
      .prepare(
        `SELECT event_id FROM stfc_parsed_battles
      WHERE event_id > ? ORDER BY event_id LIMIT ?`,
      )
      .all(this.cursor, this.window) as { event_id: number }[];
    if (!window.length) {
      this.cursor = 0;
      return { ids: [] as number[], scanned: 0 };
    }
    const ids = this.db
      .prepare(
        `SELECT pb.event_id FROM stfc_parsed_battles pb
      LEFT JOIN stfc_battle_quick_facts q ON q.event_id=pb.event_id
      WHERE pb.event_id IN (SELECT value FROM json_each(?))
        AND (q.event_id IS NULL OR datetime(q.updated_at) < datetime(pb.parsed_at)
          ${scored ? "OR NOT EXISTS (SELECT 1 FROM stfc_crew_scored_cache_state_v1 c WHERE c.event_id=pb.event_id)" : ""})
      ORDER BY pb.event_id LIMIT ?`,
      )
      .all(JSON.stringify(window.map((r) => r.event_id)), limit) as { event_id: number }[];
    this.cursor =
      ids.length >= limit ? ids[ids.length - 1].event_id : window[window.length - 1].event_id;
    return { ids: ids.map((r) => r.event_id), scanned: window.length };
  }
  retry(ids: number[]) {
    if (ids.length) this.cursor = Math.min(...ids) - 1;
  }
}
