import { randomBytes } from "node:crypto";
import { db } from "./db.ts";

const flags = new Set(process.argv.slice(2).filter((arg) => arg.startsWith("--")));
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const displayName = positional[0]?.trim();
const allianceId = positional[1]?.trim() || "default";
const playerId = positional[2]?.trim() || null;
const canWriteMcp = flags.has("--mcp-write") ? 1 : 0;
const battlelogsShared = flags.has("--private-battlelogs") ? 0 : 1;

if (!displayName) {
    console.error("Usage: npm run create:api-client -- \"Display Name\" [alliance_id] [player_id] [--mcp-write]");
    process.exit(1);
}

db.exec(`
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
`);

function ensureColumn(table: string, column: string, definition: string) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((row) => row.name === column)) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
    }
}

ensureColumn("api_clients", "can_read_mcp", "INTEGER NOT NULL DEFAULT 1");
ensureColumn("api_clients", "can_write_mcp", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("api_clients", "battlelogs_shared", "INTEGER NOT NULL DEFAULT 1");

const token = randomBytes(32).toString("hex");

db.prepare(`
    INSERT INTO api_clients (api_key, display_name, player_id, alliance_id, can_read_mcp, can_write_mcp, battlelogs_shared, is_active)
    VALUES (?, ?, ?, ?, 1, ?, ?, 1)
`).run(token, displayName, playerId, allianceId, canWriteMcp, battlelogsShared);

console.log(`Created active API client for ${displayName}`);
console.log(`alliance_id=${allianceId}`);
if (playerId) console.log(`player_id=${playerId}`);
console.log(`can_read_mcp=1`);
console.log(`can_write_mcp=${canWriteMcp}`);
console.log(`battlelogs_shared=${battlelogsShared}`);
console.log(token);
