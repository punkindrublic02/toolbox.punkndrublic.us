import { db, initDb } from "./db.ts";
import { normalizeRawJson } from "./normalizeRawJson.ts";
import { populateParsedBreakouts } from "./parseAndStore.ts";

function argValue(name: string, fallback: number) {
    const prefix = `--${name}=`;
    const match = process.argv.find((arg) => arg.startsWith(prefix));
    if (!match) return fallback;
    const value = Number(match.slice(prefix.length));
    return Number.isFinite(value) ? value : fallback;
}

const fromId = argValue("from", 1);
const toId = argValue("to", Number.MAX_SAFE_INTEGER);
const limit = Math.max(1, Math.min(argValue("limit", 1000), 10000));

try {
    initDb();
} catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const tableExists = db.prepare(`
        SELECT 1
        FROM sqlite_master
        WHERE type = 'table'
          AND name = 'stfc_parsed_battle_targets'
    `).get();
    if (!tableExists) throw error;
    console.warn(`[backfill] initDb skipped after error; target table already exists: ${message}`);
}

const ids = db.prepare(`
    SELECT pb.event_id
    FROM stfc_parsed_battles pb
    LEFT JOIN stfc_parsed_battle_targets pbt ON pbt.event_id = pb.event_id
    WHERE pb.event_id >= ?
      AND pb.event_id <= ?
      AND pb.parsed_json IS NOT NULL
      AND COALESCE(json_array_length(json_extract(pb.parsed_json, '$.allShips')), 0) > 0
      AND pbt.event_id IS NULL
    ORDER BY pb.event_id
    LIMIT ?
`).all(fromId, toId, limit) as any[];

const getBattle = db.prepare(`
    SELECT
      pb.event_id,
      pb.parsed_json,
      COALESCE(e.raw_json, pb.raw_json) AS raw_json
    FROM stfc_parsed_battles pb
    LEFT JOIN stfc_events e ON e.id = pb.event_id
    WHERE pb.event_id = ?
`);

let updated = 0;
let failed = 0;

for (const idRow of ids) {
    try {
        const row = getBattle.get(idRow.event_id) as any;
        if (!row) continue;
        const parsedData = JSON.parse(row.parsed_json);
        const normalized = row.raw_json ? normalizeRawJson(row.raw_json) : null;
        populateParsedBreakouts(Number(row.event_id), normalized ?? {}, parsedData);
        updated += 1;
        console.log(`backfilled ${row.event_id}: ships=${parsedData.allShips?.length ?? 0}`);
    } catch (error) {
        failed += 1;
        console.error(`failed ${idRow.event_id}:`, error instanceof Error ? error.message : error);
    }
}

console.log(JSON.stringify({ scanned: ids.length, updated, failed }, null, 2));
db.close();
