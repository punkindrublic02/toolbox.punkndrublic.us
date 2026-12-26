import type Database from "better-sqlite3";

// Advance over a bounded ID window, including failed parses, rather than scanning
// all historical JSON or retrying the same malformed first row every few seconds.
export class ParseCandidates {
  private after = 0;
  constructor(
    private readonly db: Database.Database,
    private readonly windowSize = 128,
  ) {}

  next(limit: number) {
    const ids = this.db
      .prepare(`SELECT id FROM stfc_events WHERE id > ? ORDER BY id LIMIT ?`)
      .all(this.after, this.windowSize) as { id: number }[];
    if (!ids.length) {
      this.after = 0;
      return { rows: [] as { id: number; raw_json: string }[], hasMore: false };
    }
    const end = ids[ids.length - 1].id;
    const rows = this.db
      .prepare(
        `SELECT e.id,e.raw_json FROM stfc_events e
            WHERE e.id > ? AND e.id <= ?
              AND NOT EXISTS (SELECT 1 FROM stfc_parsed_battles pb WHERE pb.event_id=e.id)
              AND (e.type='battlelog' OR e.battle_id IS NOT NULL
                OR e.raw_json LIKE '%"battle_log"%' OR e.raw_json LIKE '%"battleLog"%')
            ORDER BY e.id LIMIT ?`,
      )
      .all(this.after, end, limit) as { id: number; raw_json: string }[];
    this.after = rows.length === limit ? rows[rows.length - 1].id : end;
    return { rows, hasMore: true };
  }
}
