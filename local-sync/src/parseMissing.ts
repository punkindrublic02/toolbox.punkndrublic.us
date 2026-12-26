import { db } from "./db";
import { parseWithFrontendParser } from "./frontendParser";
import { saveFrontendParse } from "./parseAndStore";

function argValue(name: string, fallback: number) {
    const prefix = `--${name}=`;
    const match = process.argv.find((arg) => arg.startsWith(prefix));
    if (!match) return fallback;
    const value = Number(match.slice(prefix.length));
    return Number.isFinite(value) ? value : fallback;
}

const fromId = argValue("from", 1);
const toId = argValue("to", Number.MAX_SAFE_INTEGER);
const limit = Math.max(1, Math.min(argValue("limit", 500), 5000));

const rows = db.prepare(`
    SELECT e.id, e.type, e.raw_json
    FROM stfc_events e
    LEFT JOIN stfc_parsed_battles pb ON pb.event_id = e.id
    WHERE e.id >= ?
      AND e.id <= ?
      AND pb.event_id IS NULL
      AND (
        e.type = 'battlelog'
        OR e.battle_id IS NOT NULL
        OR e.raw_json LIKE '%"battle_log"%'
        OR e.raw_json LIKE '%"battleLog"%'
      )
    ORDER BY e.id
    LIMIT ?
`).all(fromId, toId, limit) as any[];

let parsed = 0;
let failed = 0;

for (const row of rows) {
    try {
        const raw = JSON.parse(row.raw_json);
        const parsedJson = await parseWithFrontendParser(raw);
        saveFrontendParse(Number(row.id), { parsed_json: parsedJson });
        parsed += 1;
        console.log(`parsed ${row.id}: ships=${parsedJson.allShips?.length ?? 0} rounds=${parsedJson.battleLog?.length ?? 0}`);
    } catch (error) {
        failed += 1;
        console.error(`failed ${row.id}:`, error instanceof Error ? error.message : error);
    }
}

console.log(JSON.stringify({ scanned: rows.length, parsed, failed }, null, 2));
db.close();
