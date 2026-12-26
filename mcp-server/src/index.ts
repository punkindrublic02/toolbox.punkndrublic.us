import { crewTools, callCrewTool } from "./crewTools";
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import httpProxy from "http-proxy";
import Database from "better-sqlite3";
import { ReadQueryPool } from "../../local-sync/src/readQueries";
import "./env.js";
import crypto from "node:crypto";
import { scopeAnalyticsToEvents, scopeAnalyticsForFilters, battleWindow, hostileKey, analyticsFilterQuery } from "./analyticsScope";
const PORT = Number(process.env.STFC_MCP_BRIDGE_PORT ?? process.env.PORT ?? 8085);
const HOST = process.env.STFC_MCP_BRIDGE_HOST ?? "127.0.0.1";
const PYTHON_PATH = process.env.STFC_PYTHON_PATH ?? "python";
const PYTHON_APP =
    process.env.STFC_PYTHON_APP ??
    "../stfc-backend/src/app.py";
const PYTHON_APP_PATH = path.resolve(process.cwd(), PYTHON_APP);
const MCP_PROXY_TARGET =
    process.env.STFC_MCP_PROXY_TARGET ??
    `http://${process.env.STFC_MCP_HOST ?? "127.0.0.1"}:${process.env.STFC_MCP_PORT ?? 8084}`;
const STFC_API_BASE = process.env.STFC_LOCAL_SYNC_URL_DEV ?? "http://127.0.0.1:8787";
const PARSED_DB_PATH =
    process.env.STFC_PARSED_DB_PATH ??
    process.env.STFC_DB_PATH ;
const DB_BACKUP_DIR = process.env.STFC_DB_BACKUP_DIR ?? path.resolve("backups");

const app = express();
const mcpRateCounters = new Map<string, { count: number; resetAt: number }>();
const WRITE_CAPABLE_MCP_TOOLS = new Set([
    "save_crew_preset", "send_crew_to_mod",
    "run_query",
    "archive_query",
    "save_ts_parse_result",
    "reimport_entities_from_all_json",
]);

type McpApiClient = {
    id: number;
    display_name?: string | null;
    player_id?: string | null;
    alliance_id?: string | null;
    can_read_mcp?: number;
    can_write_mcp?: number;
};

app.use(cors());
app.use(express.json());

console.log("[mcp] starting python MCP...");

const py = spawn(PYTHON_PATH, [PYTHON_APP_PATH], {
    cwd: process.cwd(),
    stdio: "inherit",
    windowsHide: true,
});

py.on("exit", (code) => {
    console.error(`[mcp] python process exited with code ${code}`);
});

function stopPython() {
    if (!py.killed) {
        py.kill();
    }
}

process.on("exit", stopPython);
process.on("SIGINT", () => {
    stopPython();
    process.exit(130);
});
process.on("SIGTERM", () => {
    stopPython();
    process.exit(143);
});

function mcpAuthRequired() {
    const value = process.env.STFC_MCP_REQUIRE_API_CLIENT_AUTH;
    if (value === undefined) return true;
    return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function mcpRequestToken(req: Request) {
    const authorization = req.get("authorization") ?? "";
    const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
    const queryToken = typeof req.query.token === "string" ? req.query.token : undefined;

    return (
        bearerMatch?.[1] ??
        req.get("x-api-key") ??
        req.get("x-stfc-token") ??
        req.get("x-stfc-sync-token") ??
        queryToken ??
        ""
    ).trim();
}

function requireMcpApiClient(req: Request, res: Response, next: NextFunction) {
    if (!mcpAuthRequired()) {
        next();
        return;
    }

    const token = mcpRequestToken(req);
    if (!token) {
        res.status(401).json({ error: "STFC API token required" });
        return;
    }

    const db = openParsedDb();
    try {
        const client = db.prepare(`
            SELECT id, display_name, player_id, alliance_id, can_read_mcp, can_write_mcp
            FROM api_clients
            WHERE api_key = ? AND is_active = 1
        `).get(token);

        if (!client) {
            res.status(403).json({ error: "STFC API token invalid or inactive" });
            return;
        }

        if (!(client as any).can_read_mcp) {
            res.status(403).json({ error: "STFC API token is not allowed to use MCP" });
            return;
        }

        const hourlyLimit = Number(process.env.STFC_MCP_HOURLY_LIMIT ?? 240);
        const now = Date.now();
        const tokenHash = `${(client as any).id}:${token.slice(-8)}`;
        const current = mcpRateCounters.get(tokenHash);
        const counter = current && current.resetAt > now
            ? current
            : { count: 0, resetAt: now + 60 * 60 * 1000 };
        counter.count += 1;
        mcpRateCounters.set(tokenHash, counter);

        if (Number.isFinite(hourlyLimit) && hourlyLimit > 0 && counter.count > hourlyLimit) {
            res.status(429).json({ error: `MCP request limit reached. Limit is ${hourlyLimit} requests per hour.` });
            return;
        }

        res.locals.apiClient = client;
        req.headers["x-stfc-mcp-client-id"] = String((client as any).id);
        req.headers["x-stfc-mcp-can-write"] = (client as any).can_write_mcp ? "1" : "0";
        next();
    } catch (error) {
        res.status(503).json({
            error: error instanceof Error ? error.message : "Could not validate STFC API token",
        });
    } finally {
        db.close();
    }
}

interface Cohort {
    cohortId: string;
    createdAt: number;
    battleIds: number[];
    metadata: {
        player: string | null;
        playerShip: string | null;
        targetQuery: string | null;
        targetFamily: string | null;
        targetLevel: number | null;
        days: number;
    };
}


function resolveBattleCohort(args: Record<string, unknown>, client?: McpApiClient) {
    cleanExpiredCohorts();

    const player = nullableText(args.player);
    const playerShip = nullableText(args.player_ship);
    const targetQuery = nullableText(args.target_query);
    const targetFamily = nullableText(args.target_family);
    const targetLevel = args.target_level !== undefined && args.target_level !== null ? Number(args.target_level) : null;
    const days = Math.max(1, Math.min(Number(args.days ?? 90), 3650));

    if (!player || !playerShip || (!targetQuery && !targetFamily)) {
        throw new Error("Missing required query constraints: 'player', 'player_ship', and either 'target_query' or 'target_family' must be specified.");
    }

    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("cb.event_id", client);
        const searchLike = targetQuery ? `%${targetQuery}%` : null;

        const rows = db.prepare(`
      SELECT 
        cb.event_id,
        cb.battle_time,
        cb.opponent_ship_level AS hostile_level
      FROM stfc_comparable_battles cb
      WHERE lower(COALESCE(cb.player_name, cb.display_name, '')) LIKE lower(?)
        AND lower(cb.ship_name) LIKE lower(?)
        AND (? IS NULL OR cb.opponent_ship_level = ?)
        AND datetime(cb.battle_time) >= datetime('now', '-' || ? || ' days')
        AND (
          ? IS NULL OR lower(cb.target_family) LIKE lower(?)
        )
        AND (
          ? IS NULL OR (
            cb.opponent_ship_name LIKE ?
            OR cb.target_family LIKE ?
            OR cb.comparison_key LIKE ?
            OR cb.ship_name LIKE ?
            OR cb.bridge_crew LIKE ?
          )
        )
        ${scope.sql}
      ORDER BY cb.battle_time DESC
    `).all(
            likeText(player),
            likeText(playerShip),
            targetLevel, targetLevel,
            days,
            targetFamily, likeText(targetFamily),
            searchLike, searchLike, searchLike, searchLike, searchLike, searchLike,
            ...scope.params
        ) as Array<{ event_id: number; battle_time: string; hostile_level: number }>;

        if (rows.length === 0) {
            return {
                error: "No battles matched the specified constraints.",
                filters_applied: { player, player_ship: playerShip, target_query: targetQuery, target_family: targetFamily, target_level: targetLevel, days }
            };
        }

        const cohortId = crypto.randomBytes(6).toString("hex");
        const battleIds = rows.map(r => r.event_id);
        const levelsSet = Array.from(new Set(rows.map(r => r.hostile_level))).sort((a, b) => a - b);

        // Save cohort into server memory
        cohortCache.set(cohortId, {
            cohortId,
            createdAt: Date.now(),
            battleIds,
            metadata: { player, playerShip, targetQuery, targetFamily, targetLevel, days }
        });

        return {
            cohort_id: cohortId,
            matched_battles: rows.length,
            filters_applied: {
                player,
                player_ship: playerShip,
                target_query: targetQuery,
                target_family: targetFamily,
                target_levels: levelsSet,
                date_range: {
                    start: rows[rows.length - 1].battle_time,
                    end: rows[0].battle_time
                }
            }
        };
    } finally {
        db.close();
    }
}
// In-memory cache for active cohorts (TTL: 15 minutes)
const cohortCache = new Map<string, Cohort>();

function cleanExpiredCohorts() {
    const now = Date.now();
    for (const [id, cohort] of cohortCache.entries()) {
        if (now - cohort.createdAt > 15 * 60 * 1000) {
            cohortCache.delete(id);
        }
    }
}

function envFlag(name: string, fallback = false) {
    const value = process.env[name];
    if (value === undefined) return fallback;
    return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function mcpEventScope(alias: string, client?: McpApiClient) {
    if (!envFlag("STFC_ENFORCE_ALLIANCE_SCOPING", false) || !client?.alliance_id) {
        return { sql: "", params: [] as unknown[] };
    }

    const legacyOwnerAlliance = process.env.STFC_LEGACY_UNSCOPED_ALLIANCE_ID?.trim() || "default";
    if (client.alliance_id === legacyOwnerAlliance) {
        return {
            sql: ` AND (${alias}.uploader_alliance_id = ? OR ${alias}.uploader_alliance_id IS NULL)`,
            params: [client.alliance_id],
        };
    }

    return {
        sql: ` AND ${alias}.uploader_alliance_id = ?`,
        params: [client.alliance_id],
    };
}

function mcpEventIdScope(eventIdExpression: string, client?: McpApiClient) {
    const scope = mcpEventScope("e", client);
    if (!scope.sql) return { sql: "", params: [] as unknown[] };
    return {
        sql: ` AND ${eventIdExpression} IN (SELECT e.id FROM stfc_events e WHERE 1 = 1 ${scope.sql})`,
        params: scope.params,
    };
}

const proxy = httpProxy.createProxyServer({
    target: MCP_PROXY_TARGET,
    changeOrigin: true,
});

proxy.on("error", (error, _req, res) => {
    const response = res as any;
    const payload = JSON.stringify({
        error: "MCP proxy target unavailable",
        detail: error instanceof Error ? error.message : String(error),
        target: MCP_PROXY_TARGET,
    });
    if (!response.headersSent) {
        response.writeHead(502, { "content-type": "application/json" });
    }
    response.end(payload);
});

function proxyToPythonMcp(req: Request, res: Response) {
    proxy.web(req, res);
}

app.get("/sse", requireMcpApiClient, proxyToPythonMcp);
app.all(["/messages", "/messages/*"], requireMcpApiClient, proxyToPythonMcp);

function mcpText(text: string) {
    return {
        content: [
            {
                type: "text",
                text,
            },
        ],
    };
}

const MCP_TEXT_OUTPUT_SCHEMA = {
    type: "object",
    properties: {
        content: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    type: { type: "string" },
                    text: { type: "string" },
                },
                required: ["type", "text"],
                additionalProperties: true,
            },
        },
    },
    required: ["content"],
    additionalProperties: true,
};

function withOutputSchema<T extends Record<string, unknown>>(tools: T[]) {
    return tools.map((tool) => ({
        ...tool,
        outputSchema: tool.outputSchema ?? MCP_TEXT_OUTPUT_SCHEMA,
    }));
}

function mcpResult(id: unknown, result: unknown) {
    return {
        jsonrpc: "2.0",
        id,
        result,
    };
}

function mcpError(id: unknown, code: number, message: string) {
    return {
        jsonrpc: "2.0",
        id,
        error: {
            code,
            message,
        },
    };
}

type ParsedBattleRow = {
    id: number;
    event_id: number | null;
    battle_id: string | null;
    battle_time: string | null;
    initiator_id: string | null;
    target_id: string | null;
    initiator_wins: number;
    analytics_initiator_wins?: number | null;
    parsed_json: string;
    raw_json: string | null;
    parse_error: string | null;
    parsed_at: string;
    summary_text: string | null;
    event_time?: string | null;
    attacker?: string | null;
    defender?: string | null;
    event_raw_json?: string | null;
};

function openParsedDb() {
    return new Database(PARSED_DB_PATH, {
        readonly: true,
        fileMustExist: true,
    });
}

function isReadOnlySql(sql: string) {
    return /^\s*(select|with|pragma\s+(table_info|index_list|database_list|foreign_key_list)\b)/i.test(sql);
}
function normalizeLookupText(value: unknown) {
    return String(value ?? "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
}

function normalizeShipLookup(value: unknown) {
    const compact = compactText(value);

    if (!compact) return "";

    const aliases: Record<string, string> = {
        excelsior: "u.s.s. excelsior",
        ussexcelsior: "u.s.s. excelsior",
        vengeance: "u.s.s. vengeance",
        ussvengeance: "u.s.s. vengeance",
        dauntless: "u.s.s. dauntless",
        ussdauntless: "u.s.s. dauntless",
        revenant: "ss revenant",
        ssrevenant: "ss revenant",
        gs31: "gs-31",
        monaveen: "monaveen",
        enterprisee: "u.s.s. enterprise-e",
        ussenterprisee: "u.s.s. enterprise-e",
        relativity: "u.s.s. relativity",
        ussrelativity: "u.s.s. relativity",
    };

    return aliases[compact] ?? normalizeLookupText(value);
}

function formatPctNumber(value: unknown, digits = 4) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    const pct = Math.abs(n) <= 1 ? n * 100 : n;
    return Number(pct.toFixed(digits));
}

function fastLimit(value: unknown, fallback = 10, max = 50) {
    const n = Number(value ?? fallback);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(1, Math.min(Math.floor(n), max));
}
function normalizedSqlLimit(sql: string, limit = 200) {
    const trimmed = sql.trim().replace(/;+\s*$/g, "");
    if (!isReadOnlySql(trimmed)) {
        throw new Error("Only read-only SELECT/WITH/metadata PRAGMA queries are allowed.");
    }
    if (/\b(insert|update|delete|drop|alter|create|attach|detach|vacuum|reindex|replace)\b/i.test(trimmed)) {
        throw new Error("SQL contains a blocked keyword. Use the dedicated read tools for normal questions.");
    }
    if (/\blimit\s+\d+\b/i.test(trimmed)) return trimmed;
    return `${trimmed} LIMIT ${Math.max(1, Math.min(limit, 500))}`;
}

// Keep MCP background reads at one alongside the API's two, rather than
// launching an uncapped SQLite worker for every tool call.
const mcpReads = new ReadQueryPool(15000, 1, 4);
// Keep short chat lookups independent of long-running analytics and custom SQL.
const battleReads = new ReadQueryPool(8000, 2, 4);
process.once("exit", () => battleReads.close());
process.once("exit", () => mcpReads.close());
function runReadOnlySqlInWorker(dbPath: string, query: string, timeoutMs = 2500): Promise<Record<string, unknown>[]> {
    return mcpReads.query({path: dbPath, sql: query, timeoutMs});
}

async function runLiveQuery(args: Record<string, unknown>) {
    const sql = String(args.sql ?? "").trim();
    if (!sql) {
        throw new Error("run_query requires sql.");
    }
    const query = normalizedSqlLimit(sql, Number(args.limit ?? 200));
    const timeoutMs = Math.max(250, Math.min(Number(args.timeout_ms ?? process.env.STFC_MCP_QUERY_TIMEOUT_MS ?? 2500), 10000));
    return {
        db_path: PARSED_DB_PATH,
        sql: query,
        timeout_ms: timeoutMs,
        rows: await runReadOnlySqlInWorker(PARSED_DB_PATH, query, timeoutMs),
    };
}

function getTableColumns(db: Database.Database, tableName: string) {
    return new Set(
        (db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>)
            .map((column) => column.name),
    );
}

function getEventSql(db: Database.Database) {
    const columns = getTableColumns(db, "stfc_events");
    const eventTime = columns.has("timestamp")
        ? "e.timestamp"
        : columns.has("created_at")
            ? "e.created_at"
            : "NULL";
    const attacker = columns.has("attacker") ? "e.attacker" : "NULL";
    const defender = columns.has("defender") ? "e.defender" : "NULL";
    const rawJson = columns.has("raw_json") ? "e.raw_json" : "NULL";

    return {
        select: `${eventTime} AS event_time, ${attacker} AS attacker, ${defender} AS defender, ${rawJson} AS event_raw_json`,
        attacker,
        defender,
        rawJson,
    };
}

function getParsedBattle(id: number): ParsedBattleRow | undefined {
    const db = openParsedDb();
    try {
        const eventSql = getEventSql(db);
        return db.prepare(`
            SELECT pb.*, ${eventSql.select}
            FROM stfc_parsed_battles pb
            LEFT JOIN stfc_events e ON e.id = pb.event_id
            WHERE pb.event_id = @id
               OR pb.id = @id
               OR pb.battle_id = @battleId
            ORDER BY
                CASE WHEN pb.event_id = @id THEN 0 WHEN pb.id = @id THEN 1 ELSE 2 END
            LIMIT 1
        `).get({ id, battleId: String(id) }) as ParsedBattleRow | undefined;
    } finally {
        db.close();
    }
}

async function getRecentParsedBattles(limit: number, client?: McpApiClient, opponent?: unknown): Promise<ParsedBattleRow[]> {
    const count = Math.max(1, Math.min(limit,25));
    const key = hostileKey(opponent);
    if (opponent && !key) throw new Error("Use an exact hostile ID such as mar_f8c6b47e_72.");
    const db = openParsedDb();
    let select:string;
    try {select=getEventSql(db).select;} finally {db.close();}
    const recent = battleWindow(key, mcpEventScope("e", client), count);
    return battleReads.query({
        path: PARSED_DB_PATH,
        params: recent.params,
        sql: `WITH recent AS MATERIALIZED (${recent.sql}),
              hull AS (
                  SELECT s.event_id,
                         MAX(CASE WHEN s.side='initiator' THEN s.final_hhp END) AS player_hp,
                         MAX(CASE WHEN s.side='target' THEN s.final_hhp END) AS target_hp
                  FROM recent r CROSS JOIN stfc_parsed_ships s ON s.event_id=r.event_id
                  GROUP BY s.event_id
              )
              SELECT pb.event_id,pb.battle_time,pb.initiator_id,pb.target_id,pb.initiator_wins,pb.raw_json,
                     CASE WHEN h.target_hp<=0 AND h.player_hp>0 THEN 1
                          WHEN h.player_hp<=0 AND h.target_hp>0 THEN 0
                          ELSE pb.initiator_wins END AS analytics_initiator_wins, ${select}
              FROM recent r CROSS JOIN stfc_parsed_battles pb ON pb.event_id=r.event_id
              LEFT JOIN stfc_events e ON e.id=pb.event_id
              LEFT JOIN hull h ON h.event_id=pb.event_id
              ORDER BY pb.event_id DESC`
    });
}

function getHullRepairSummary(eventId: number | null, limit: number) {
    const db = openParsedDb();
    try {
        if (eventId !== null && Number.isFinite(eventId)) {
            scopeAnalyticsToEvents(db, [eventId]);
            return db.prepare(`
                SELECT *
                FROM stfc_battle_repair_summary
                WHERE event_id = ?
            `).all(eventId);
        }

        return db.prepare(`
            SELECT *
            FROM stfc_battle_repair_summary
            ORDER BY event_id DESC
            LIMIT ?
        `).all(clampLimit(limit, 10, 100));
    } finally {
        db.close();
    }
}

function getHullRepairEvents(eventId: number, limit: number) {
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT *
            FROM stfc_hull_repair
            WHERE event_id = ?
            ORDER BY round_num, event_index
            LIMIT ?
        `).all(eventId, clampLimit(limit, 100, 500));
    } finally {
        db.close();
    }
}

function getMcpDataCatalog() {
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT *
            FROM stfc_mcp_data_catalog
            ORDER BY object_name
        `).all();
    } finally {
        db.close();
    }
}

function listDatabaseArchives(args: Record<string, unknown>) {
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    if (!fs.existsSync(DB_BACKUP_DIR)) {
        return { backup_dir: DB_BACKUP_DIR, archives: [] };
    }

    const archives = fs.readdirSync(DB_BACKUP_DIR, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".db"))
        .map((entry) => {
            const fullPath = path.join(DB_BACKUP_DIR, entry.name);
            const stat = fs.statSync(fullPath);
            return {
                file_name: entry.name,
                backup_path: fullPath,
                size_bytes: stat.size,
                modified_at: stat.mtime.toISOString(),
            };
        })
        .sort((a, b) => b.modified_at.localeCompare(a.modified_at))
        .slice(0, limit);

    return {
        backup_dir: DB_BACKUP_DIR,
        live_db_path: PARSED_DB_PATH,
        archives,
    };
}

function resolveArchivePath(backupPath: string | null) {
    if (!fs.existsSync(DB_BACKUP_DIR)) {
        throw new Error(`Backup directory does not exist: ${DB_BACKUP_DIR}`);
    }

    const selected = backupPath
        ? path.resolve(backupPath)
        : listDatabaseArchives({ limit: 1 }).archives?.[0]?.backup_path;
    if (!selected) {
        throw new Error(`No archive database found in ${DB_BACKUP_DIR}`);
    }

    const backupRoot = path.resolve(DB_BACKUP_DIR);
    const resolved = path.resolve(selected);
    if (!resolved.toLowerCase().startsWith(`${backupRoot.toLowerCase()}${path.sep}`)) {
        throw new Error("Archive path must be inside STFC_DB_BACKUP_DIR.");
    }
    if (!resolved.toLowerCase().endsWith(".db")) {
        throw new Error("Archive path must be a .db file.");
    }
    if (!fs.existsSync(resolved)) {
        throw new Error(`Archive database not found: ${resolved}`);
    }
    return resolved;
}

function queryDatabaseArchive(args: Record<string, unknown>) {
    const sql = String(args.sql ?? "").trim();
    if (!sql) {
        throw new Error("archive_query requires sql.");
    }
    const archivePath = resolveArchivePath(nullableText(args.backup_path));
    const query = normalizedSqlLimit(sql, Number(args.limit ?? 200));
    const db = new Database(archivePath, { readonly: true, fileMustExist: true });
    try {
        db.pragma("query_only = ON");
        return {
            archive_path: archivePath,
            sql: query,
            rows: db.prepare(query).all(),
        };
    } finally {
        db.close();
    }
}

function searchGameEntities(args: Record<string, unknown>) {
    const query = nullableText(args.query);
    const entityType = nullableText(args.entity_type);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    const db = openParsedDb();
    try {
        const candidates = db.prepare(`
            SELECT
              entity_id,
              entity_type,
              loca_id,
              display_name,
              human_text,
              source_table,
              NULL AS alias,
              NULL AS canonical_name,
              NULL AS alias_confidence
            FROM stfc_game_entity_catalog
            WHERE (? IS NULL OR entity_type = ?)
              AND (? IS NULL OR COALESCE(display_name, human_text, entity_id, '') LIKE ?)
            ORDER BY
              CASE WHEN lower(COALESCE(display_name, '')) = lower(?) THEN 0 ELSE 1 END,
              entity_type,
              display_name
            LIMIT 200
        `).all(entityType, entityType, query, likeText(query), query) as Array<Record<string, unknown>>;

        if (query) {
            const aliasRows = db.prepare(`
                SELECT
                  g.entity_id,
                  g.entity_type,
                  g.loca_id,
                  g.display_name,
                  g.human_text,
                  g.source_table,
                  a.alias,
                  a.canonical_name,
                  a.confidence AS alias_confidence
                FROM stfc_entity_alias_catalog a
                LEFT JOIN stfc_game_entity_catalog g
                  ON lower(g.entity_id) = lower(a.canonical_id)
                  OR lower(COALESCE(g.display_name, g.human_text, '')) = lower(a.canonical_name)
                WHERE (? IS NULL OR a.canonical_type = ? OR g.entity_type = ?)
                  AND (a.alias LIKE ? OR a.canonical_name LIKE ?)
                ORDER BY a.confidence DESC, a.alias
                LIMIT 200
            `).all(entityType, entityType, entityType, likeText(query), likeText(query)) as Array<Record<string, unknown>>;
            candidates.push(...aliasRows);

            const fragment = compactText(query).slice(0, 4);
            if (fragment.length >= 3) {
                const fragmentLike = `%${fragment}%`;
                const fragmentRows = db.prepare(`
                    SELECT
                      entity_id,
                      entity_type,
                      loca_id,
                      display_name,
                      human_text,
                      source_table,
                      NULL AS alias,
                      NULL AS canonical_name,
                      NULL AS alias_confidence
                    FROM stfc_game_entity_catalog
                    WHERE (? IS NULL OR entity_type = ?)
                      AND (
                        lower(COALESCE(display_name, '')) LIKE ?
                        OR lower(COALESCE(human_text, '')) LIKE ?
                        OR lower(COALESCE(entity_id, '')) LIKE ?
                      )
                    LIMIT 300
                `).all(entityType, entityType, fragmentLike, fragmentLike, fragmentLike) as Array<Record<string, unknown>>;
                candidates.push(...fragmentRows);
            }
        }

        const byKey = new Map<string, Record<string, unknown> & { aliases: string[]; match_score: number }>();
        for (const row of candidates) {
            const key = `${row.entity_type}:${row.entity_id}`;
            const existing = byKey.get(key) ?? { ...row, aliases: [], match_score: 0 };
            if (row.alias && !existing.aliases.includes(String(row.alias))) existing.aliases.push(String(row.alias));
            existing.match_score = Math.max(
                existing.match_score,
                fuzzyScore(query, [row.entity_id, row.display_name, row.human_text, row.alias, row.canonical_name]),
            );
            byKey.set(key, existing);
        }

        if (query && byKey.size < limit) {
            const broad = db.prepare(`
                SELECT
                  entity_id,
                  entity_type,
                  loca_id,
                  display_name,
                  human_text,
                  source_table,
                  NULL AS alias,
                  NULL AS canonical_name,
                  NULL AS alias_confidence
                FROM stfc_game_entity_catalog
                WHERE (? IS NULL OR entity_type = ?)
                ORDER BY entity_type, display_name
                LIMIT 750
            `).all(entityType, entityType) as Array<Record<string, unknown>>;
            for (const row of broad) {
                const score = fuzzyScore(query, [row.entity_id, row.display_name, row.human_text]);
                if (score < 45) continue;
                const key = `${row.entity_type}:${row.entity_id}`;
                const existing = byKey.get(key) ?? { ...row, aliases: [], match_score: 0 };
                existing.match_score = Math.max(existing.match_score, score);
                byKey.set(key, existing);
            }
        }

        return [...byKey.values()]
            .sort((a, b) =>
                b.match_score - a.match_score
                || Number(b.alias_confidence ?? 0) - Number(a.alias_confidence ?? 0)
                || String(a.entity_type ?? "").localeCompare(String(b.entity_type ?? ""))
                || String(a.display_name ?? "").localeCompare(String(b.display_name ?? ""))
            )
            .slice(0, limit);
    } finally {
        db.close();
    }
}

function getOfficerAbilityCatalog(args: Record<string, unknown>) {
    const officer = nullableText(args.officer);
    const ability = nullableText(args.ability);
    const role = nullableText(args.role);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT
              officer_id,
              officer_name,
              ability_role,
              ability_id,
              ability_name,
              ability_title,
              ability_text,
              value_is_percentage,
              show_percentage,
              value_type,
              ranked_is_value_chance,
              values_json
            FROM stfc_officer_ability_catalog
            WHERE (? IS NULL OR COALESCE(officer_name, CAST(officer_id AS TEXT), '') LIKE ?)
              AND (
                ? IS NULL
                OR COALESCE(ability_name, '') LIKE ?
                OR COALESCE(ability_title, '') LIKE ?
                OR COALESCE(ability_text, '') LIKE ?
                OR CAST(ability_id AS TEXT) = ?
              )
              AND (? IS NULL OR ability_role = ? OR source_field = ?)
            ORDER BY
              CASE WHEN lower(COALESCE(officer_name, '')) = lower(?) THEN 0 ELSE 1 END,
              officer_name,
              CASE ability_role
                WHEN 'captain' THEN 0
                WHEN 'bridge' THEN 1
                WHEN 'below_decks' THEN 2
                ELSE 3
              END
            LIMIT ?
        `).all(
            officer,
            likeText(officer),
            ability,
            likeText(ability),
            likeText(ability),
            likeText(ability),
            ability,
            role,
            role,
            role,
            officer,
            limit,
        );
    } finally {
        db.close();
    }
}

function normalizeName(value: unknown) {
    return String(value ?? "").trim().toLowerCase();
}

function splitCrewNames(value: unknown) {
    return String(value ?? "")
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
}

function getOfficerCapabilityRules(args: Record<string, unknown>) {
    const officer = nullableText(args.officer);
    const role = nullableText(args.role);
    const status = nullableText(args.status);
    const capabilityType = nullableText(args.capability_type);
    const encounterFamily = nullableText(args.encounter_family);
    const targetFamily = nullableText(args.target_family);
    const targetLevel = args.target_level === undefined || args.target_level === null ? null : Number(args.target_level);
    const limit = clampLimit(Number(args.limit ?? 50), 50, 200);

    if (targetLevel !== null && !Number.isFinite(targetLevel)) {
        throw new Error("officer_capability_rules target_level must be numeric when provided.");
    }

    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT
              r.*,
              oac.ability_id,
              oac.ability_name,
              oac.ability_title,
              oac.ability_text
            FROM stfc_officer_capability_rules r
            LEFT JOIN stfc_officer_ability_catalog oac
              ON lower(oac.officer_name) = lower(r.officer_name)
             AND (r.ability_role IS NULL OR oac.ability_role = r.ability_role)
            WHERE (? IS NULL OR r.officer_name LIKE ? OR CAST(r.officer_id AS TEXT) = ?)
              AND (? IS NULL OR r.ability_role = ? OR r.ability_role IS NULL)
              AND (? IS NULL OR r.rule_status = ?)
              AND (? IS NULL OR r.capability_type = ?)
              AND (? IS NULL OR r.encounter_family = ? OR r.encounter_family IS NULL)
              AND (? IS NULL OR r.target_family LIKE ? OR r.target_family IS NULL)
              AND (
                ? IS NULL
                OR ((r.min_target_level IS NULL OR r.min_target_level <= ?)
                    AND (r.max_target_level IS NULL OR r.max_target_level >= ?))
                OR (r.min_target_level IS NULL AND r.max_target_level IS NULL)
              )
            ORDER BY
              CASE WHEN lower(r.officer_name) = lower(?) THEN 0 ELSE 1 END,
              r.confidence DESC,
              r.officer_name,
              r.capability_type,
              r.rule_id
            LIMIT ?
        `).all(
            officer, likeText(officer), officer,
            role, role,
            status, status,
            capabilityType, capabilityType,
            encounterFamily, encounterFamily,
            targetFamily, likeText(targetFamily),
            targetLevel, targetLevel, targetLevel,
            officer,
            limit,
        );
    } finally {
        db.close();
    }
}

function contextualizeOfficerRules(
    rules: Record<string, any>[],
    context: {
        officer?: string | null;
        encounterFamily?: string | null;
        targetFamily?: string | null;
        targetLevel?: number | null;
        crewNames?: string[];
    },
) {
    const requestedOfficer = normalizeName(context.officer);
    const crew = new Set((context.crewNames ?? []).map(normalizeName).filter(Boolean));

    return rules.map((rule) => {
        const reasons: string[] = [];
        const officerName = normalizeName(rule.officer_name);
        const conflictName = normalizeName(rule.conflicts_with_officer_name);
        const requiredName = normalizeName(rule.requires_officer_name);
        const targetLevel = context.targetLevel;

        if (requestedOfficer && officerName === requestedOfficer) reasons.push("requested_officer");
        if (officerName && crew.has(officerName)) reasons.push("officer_in_current_crew");
        if (conflictName && crew.has(conflictName)) reasons.push("conflicting_officer_in_current_crew");
        if (requiredName && crew.has(requiredName)) reasons.push("required_officer_present");
        if (requiredName && crew.size && !crew.has(requiredName)) reasons.push("required_officer_missing");
        if (rule.encounter_family && context.encounterFamily && rule.encounter_family === context.encounterFamily) reasons.push("encounter_family_match");
        if (rule.target_family && context.targetFamily && String(context.targetFamily).includes(String(rule.target_family))) reasons.push("target_family_match");
        if (
            Number.isFinite(targetLevel) &&
            ((rule.min_target_level === null || rule.min_target_level === undefined || Number(rule.min_target_level) <= Number(targetLevel)) &&
                (rule.max_target_level === null || rule.max_target_level === undefined || Number(rule.max_target_level) >= Number(targetLevel)))
        ) {
            reasons.push("target_level_in_rule_range");
        }

        return {
            ...rule,
            context_match_reasons: [...new Set(reasons)],
            applies_to_current_context: reasons.length > 0,
        };
    });
}

function lookupAliases(args: Record<string, unknown>) {
    const query = nullableText(args.query);
    const canonicalType = nullableText(args.canonical_type);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    const resolved = query ? resolveQuestionEntities(query) : null;
    const resolverMatches: Record<string, unknown>[] = [];
    if (resolved?.raw_target_id) {
        const rawMarkerEncounter = resolved.encounter_family === "hostile" || resolved.encounter_family === "armada"
            ? "unknown_until_battle_resolved"
            : resolved.encounter_family;
        resolverMatches.push({
            source: "question_resolver",
            canonical_type: "raw_target_marker",
            alias: resolved.raw_target_id,
            canonical_name: resolved.raw_target_id,
            confidence: 0.95,
            target_level: resolved.target_level,
            encounter_family: rawMarkerEncounter,
            solo_or_group: resolved.solo_or_group,
            warning: resolved.warnings?.join(" ") || "Raw marker only. Use battle_facts or battle_evidence resolved_hostile_* fields before treating it as a named target.",
        });
    }
    if (resolved?.target_family) {
        resolverMatches.push({
            source: "question_resolver",
            canonical_type: "target_family",
            alias: query,
            canonical_name: resolved.target_family,
            confidence: 0.9,
            target_level: resolved.target_level,
            encounter_family: resolved.encounter_family,
            solo_or_group: resolved.solo_or_group,
        });
    }
    if (resolved?.ship) {
        resolverMatches.push({
            source: "question_resolver",
            canonical_type: "ship",
            alias: query,
            canonical_name: resolved.ship,
            confidence: 0.9,
        });
    }
    const db = openParsedDb();
    try {
        const aliasMatches = db.prepare(`
            SELECT *
            FROM stfc_entity_alias_catalog
            WHERE (? IS NULL OR canonical_type = ?)
              AND (? IS NULL OR alias LIKE ? OR canonical_name LIKE ?)
            ORDER BY
              CASE WHEN lower(alias) = lower(?) THEN 0 ELSE 1 END,
              confidence DESC,
              alias
            LIMIT ?
        `).all(
            canonicalType, canonicalType,
            query, likeText(query), likeText(query),
            query,
            limit,
        ) as Record<string, unknown>[];
        return [...resolverMatches, ...aliasMatches].slice(0, limit);
    } finally {
        db.close();
    }
}

function tokenizeQuestion(value: unknown) {
    return String(value ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9'\- ]+/g, " ")
        .split(/\s+/)
        .map((x) => x.trim())
        .filter((x) => x.length >= 3);
}

function normalizeLoose(value: unknown) {
    return String(value ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "");
}

function resolveShipFromQuestion(question: string, player?: string | null) {
    const tokens = tokenizeQuestion(question);
    const compactQuestion = normalizeLoose(question);

    const db = openParsedDb();
    try {
        db.pragma("query_only = ON");

        const rows = db.prepare(`
            SELECT
                ship_name,
                COUNT(*) AS seen_count,
                MAX(event_id) AS last_event_id,
                MAX(battle_time) AS last_seen
            FROM stfc_ship_battle_summary
            WHERE ship_name IS NOT NULL
              AND trim(ship_name) <> ''
              AND (? IS NULL OR COALESCE(player_name, display_name, '') LIKE ?)
            GROUP BY ship_name
            ORDER BY last_event_id DESC
            LIMIT 500
        `).all(
            player,
            player ? likeText(player) : null,
        ) as Array<Record<string, any>>;

        let best: Record<string, any> | null = null;
        let bestScore = 0;

        for (const row of rows) {
            const shipName = String(row.ship_name ?? "");
            const compactShip = normalizeLoose(shipName);

            let score = 0;

            if (compactQuestion.includes(compactShip)) {
                score = 100;
            } else {
                for (const token of tokens) {
                    const compactToken = normalizeLoose(token);
                    if (!compactToken) continue;

                    if (compactShip === compactToken) score = Math.max(score, 95);
                    else if (compactShip.includes(compactToken)) score = Math.max(score, 85);
                    else if (compactToken.includes(compactShip)) score = Math.max(score, 80);
                }
            }

            // Recency tie-breaker
            score += Math.min(Number(row.seen_count ?? 0), 20) * 0.1;

            if (score > bestScore) {
                best = row;
                bestScore = score;
            }
        }

        if (!best || bestScore < 70) {
            return {
                ship_name: null,
                confidence: "none",
                score: bestScore,
                candidates: rows.slice(0, 20),
            };
        }

        return {
            ship_name: best.ship_name,
            confidence: bestScore >= 90 ? "high" : "medium",
            score: bestScore,
            last_event_id: best.last_event_id,
            last_seen: best.last_seen,
            seen_count: best.seen_count,
        };
    } finally {
        db.close();
    }
}
function classifyBattleQuestion(question: string) {
    const q = question.toLowerCase();

    const wantsMitigation =
        q.includes("mitigation") ||
        q.includes("mitigating") ||
        q.includes("mitigate") ||
        q.includes("taking damage") ||
        q.includes("taking so much") ||
        q.includes("survive");

    const wantsImprovement =
        q.includes("what could i do") ||
        q.includes("what can i do") ||
        q.includes("add more") ||
        q.includes("improve") ||
        q.includes("better") ||
        q.includes("fix") ||
        q.includes("change");

    const wantsCrew =
        q.includes("crew") ||
        q.includes("officer") ||
        q.includes("below deck") ||
        q.includes("bd");

    const wantsRecent =
        q.includes("recent") ||
        q.includes("last") ||
        q.includes("just") ||
        q.includes("new setup") ||
        q.includes("latest");

    return {
        wantsMitigation,
        wantsImprovement,
        wantsCrew,
        wantsRecent,
        primaryIntent: wantsMitigation
            ? "mitigation"
            : wantsCrew
                ? "crew"
                : "battle_summary",
    };
}

function getRecentBattleContextForQuestion(args: Record<string, unknown>) {
    const question = String(args.question ?? "");
    const player = nullableText(args.player) ?? nullableText(process.env.STFC_DEFAULT_PLAYER);
    if (!player) throw new Error("Specify a player name.");
    const limit = fastLimit(args.limit, 10, 50);
    const intent = classifyBattleQuestion(question);

    const db = openParsedDb();
    try {
        db.pragma("query_only = ON");

        const recentRows = db.prepare(`
            WITH recent_events AS (
                SELECT DISTINCT s.event_id
                FROM stfc_ship_battle_summary s
                WHERE COALESCE(s.player_name, s.display_name, '') LIKE ?
                   OR s.event_id IN (
                        SELECT event_id
                        FROM stfc_ship_battle_summary
                        WHERE COALESCE(player_name, display_name, '') LIKE ?
                   )
                ORDER BY s.event_id DESC
                LIMIT ?
            ),
            ship_rows AS (
                SELECT
                    s.event_id,
                    s.battle_time,
                    s.side,
                    s.display_name,
                    s.player_name,
                    s.ship_name,
                    s.ship_level,
                    s.initial_hhp,
                    s.final_hhp,
                    s.max_hhp,
                    s.initial_shp,
                    s.final_shp,
                    s.max_shp,
                    s.damage_dealt_actual,
                    s.damage_taken_actual,
                    s.shield_damage_taken,
                    s.hull_damage_taken,
                    s.damage_taken_before_mitigation,
                    s.std_damage_mitigated,
                    s.iso_damage_mitigated,
                    s.apex_damage_mitigated,
                    s.avg_std_mitigation_pct,
                    s.avg_iso_mitigation_pct,
                    s.avg_apex_mitigation_pct,
                    s.avg_overall_mitigation_pct,
                    s.hull_repaired,
                    s.net_hull_damage_after_repairs,
                    pb.rounds,
                    pb.attacks
                FROM stfc_ship_battle_summary s
                JOIN recent_events re ON re.event_id = s.event_id
                LEFT JOIN stfc_parsed_battles pb ON pb.event_id = s.event_id
            )
            SELECT
                sr.*,
                opp.ship_name AS opponent_ship_name,
                opp.ship_level AS opponent_ship_level,
                opp.display_name AS opponent_display_name,
                opp.player_name AS opponent_player_name,
                opp.final_hhp AS opponent_final_hhp
            FROM ship_rows sr
            LEFT JOIN stfc_ship_battle_summary opp
              ON opp.event_id = sr.event_id
             AND opp.side <> sr.side
            WHERE COALESCE(sr.player_name, sr.display_name, '') LIKE ?
            ORDER BY sr.event_id DESC
        `).all(
            likeText(player),
            likeText(player),
            limit,
            likeText(player),
        ) as Array<Record<string, any>>;

        return {
            question,
            player,
            intent,
            limit,
            rows: recentRows.map((row) => ({
                ...row,
                avg_std_mitigation_pct_display: formatPctNumber(row.avg_std_mitigation_pct, 4),
                avg_iso_mitigation_pct_display: formatPctNumber(row.avg_iso_mitigation_pct, 4),
                avg_apex_mitigation_pct_display: formatPctNumber(row.avg_apex_mitigation_pct, 4),
                avg_overall_mitigation_pct_display: formatPctNumber(row.avg_overall_mitigation_pct, 6),
            })),
        };
    } finally {
        db.close();
    }
}

function getRecentCrewContextForEvents(eventIds: number[]) {
    if (!eventIds.length) return [];

    const db = openParsedDb();
    try {
        db.pragma("query_only = ON");

        const placeholders = eventIds.map(() => "?").join(",");

        return db.prepare(`
            SELECT
                event_id,
                side,
                slot_index,
                officer_id,
                officer_name,
                is_bridge,
                is_captain,
                officer_rank,
                officer_level
            FROM stfc_parsed_officers
            WHERE event_id IN (${placeholders})
            ORDER BY event_id DESC, side, is_bridge DESC, is_captain DESC, slot_index
        `).all(...eventIds);
    } finally {
        db.close();
    }
}

function getComparableMitigationRows(args: {
    player: string;
    shipName: string;
    opponentShipName?: string | null;
    opponentLevel?: number | null;
    limit?: number;
}) {
    const limit = fastLimit(args.limit, 25, 100);

    const db = openParsedDb();
    try {
        db.pragma("query_only = ON");

        return db.prepare(`
            SELECT
                s.event_id,
                s.battle_time,
                s.side,
                s.player_name,
                s.display_name,
                s.ship_name,
                s.ship_level,
                s.damage_taken_actual,
                s.damage_taken_before_mitigation,
                s.avg_std_mitigation_pct,
                s.avg_iso_mitigation_pct,
                s.avg_apex_mitigation_pct,
                s.avg_overall_mitigation_pct,
                s.hull_damage_taken,
                s.hull_repaired,
                s.net_hull_damage_after_repairs,
                opp.ship_name AS opponent_ship_name,
                opp.ship_level AS opponent_ship_level
            FROM stfc_ship_battle_summary s
            LEFT JOIN stfc_ship_battle_summary opp
              ON opp.event_id = s.event_id
             AND opp.side <> s.side
            WHERE COALESCE(s.player_name, s.display_name, '') LIKE ?
              AND s.ship_name = ?
              AND (? IS NULL OR opp.ship_name = ?)
              AND (? IS NULL OR opp.ship_level = ?)
            ORDER BY s.event_id DESC
            LIMIT ?
        `).all(
            likeText(args.player),
            args.shipName,
            args.opponentShipName ?? null,
            args.opponentShipName ?? null,
            args.opponentLevel ?? null,
            args.opponentLevel ?? null,
            limit,
        );
    } finally {
        db.close();
    }
}

function analyzeRecentBattleQuestion(args: Record<string, unknown>) {
    const question = String(args.question ?? "").trim();
    if (!question) {
        throw new Error("analyze_recent_battle_question requires question.");
    }

    const player = nullableText(args.player) ?? nullableText(process.env.STFC_DEFAULT_PLAYER);
    if (!player) throw new Error("Specify a player name.");
    const limit = fastLimit(args.limit, 10, 50);

    const recentContext = getRecentBattleContextForQuestion({
        question,
        player,
        limit,
    }) as {
        question: string;
        player: string;
        intent: ReturnType<typeof classifyBattleQuestion>;
        rows: Array<Record<string, any>>;
    };

    const playerRows = recentContext.rows;

    const eventIds = [...new Set(
        playerRows
            .map((row) => Number(row.event_id))
            .filter(Number.isFinite),
    )];

    const crewRows = getRecentCrewContextForEvents(eventIds);

    const latest = playerRows[0] ?? null;

    const comparable = latest
        ? getComparableMitigationRows({
            player,
            shipName: String(latest.ship_name ?? ""),
            opponentShipName: latest.opponent_ship_name ? String(latest.opponent_ship_name) : null,
            opponentLevel: latest.opponent_ship_level !== null && latest.opponent_ship_level !== undefined
                ? Number(latest.opponent_ship_level)
                : null,
            limit: 50,
        })
        : [];

    const mitigationRows = playerRows.filter((row) =>
        row.avg_overall_mitigation_pct !== null &&
        row.avg_overall_mitigation_pct !== undefined
    );

    const avg = (field: string, rows = mitigationRows) => {
        const values = rows
            .map((row) => Number(row[field]))
            .filter(Number.isFinite);
        return values.length
            ? values.reduce((sum, value) => sum + value, 0) / values.length
            : null;
    };

    const comparableAvg = (field: string) => {
        const values = comparable
            .map((row: any) => Number(row[field]))
            .filter(Number.isFinite);
        return values.length
            ? values.reduce((sum, value) => sum + value, 0) / values.length
            : null;
    };

    return {
        question,
        player,
        intent: recentContext.intent,
        latest_event: latest
            ? {
                event_id: latest.event_id,
                battle_time: latest.battle_time,
                ship_name: latest.ship_name,
                ship_level: latest.ship_level,
                side: latest.side,
                opponent_ship_name: latest.opponent_ship_name,
                opponent_ship_level: latest.opponent_ship_level,
                rounds: latest.rounds,
                attacks: latest.attacks,
                initial_hhp: latest.initial_hhp,
                final_hhp: latest.final_hhp,
                damage_taken_actual: latest.damage_taken_actual,
                damage_taken_before_mitigation: latest.damage_taken_before_mitigation,
                avg_std_mitigation_pct: latest.avg_std_mitigation_pct,
                avg_std_mitigation_pct_display: formatPctNumber(latest.avg_std_mitigation_pct, 4),
                avg_iso_mitigation_pct: latest.avg_iso_mitigation_pct,
                avg_iso_mitigation_pct_display: formatPctNumber(latest.avg_iso_mitigation_pct, 4),
                avg_apex_mitigation_pct: latest.avg_apex_mitigation_pct,
                avg_apex_mitigation_pct_display: formatPctNumber(latest.avg_apex_mitigation_pct, 4),
                avg_overall_mitigation_pct: latest.avg_overall_mitigation_pct,
                avg_overall_mitigation_pct_display: formatPctNumber(latest.avg_overall_mitigation_pct, 6),
                hull_damage_taken: latest.hull_damage_taken,
                hull_repaired: latest.hull_repaired,
                net_hull_damage_after_repairs: latest.net_hull_damage_after_repairs,
            }
            : null,
        recent_summary: {
            sample_size: mitigationRows.length,
            avg_std_mitigation_pct: avg("avg_std_mitigation_pct"),
            avg_std_mitigation_pct_display: formatPctNumber(avg("avg_std_mitigation_pct"), 4),
            avg_iso_mitigation_pct: avg("avg_iso_mitigation_pct"),
            avg_iso_mitigation_pct_display: formatPctNumber(avg("avg_iso_mitigation_pct"), 4),
            avg_apex_mitigation_pct: avg("avg_apex_mitigation_pct"),
            avg_apex_mitigation_pct_display: formatPctNumber(avg("avg_apex_mitigation_pct"), 4),
            avg_overall_mitigation_pct: avg("avg_overall_mitigation_pct"),
            avg_overall_mitigation_pct_display: formatPctNumber(avg("avg_overall_mitigation_pct"), 6),
            avg_hull_damage_taken: avg("hull_damage_taken"),
            avg_hull_repaired: avg("hull_repaired"),
            avg_net_hull_damage_after_repairs: avg("net_hull_damage_after_repairs"),
        },
        comparable_summary: {
            sample_size: comparable.length,
            avg_overall_mitigation_pct: comparableAvg("avg_overall_mitigation_pct"),
            avg_overall_mitigation_pct_display: formatPctNumber(comparableAvg("avg_overall_mitigation_pct"), 6),
            avg_hull_damage_taken: comparableAvg("hull_damage_taken"),
            avg_hull_repaired: comparableAvg("hull_repaired"),
            avg_net_hull_damage_after_repairs: comparableAvg("net_hull_damage_after_repairs"),
        },
        crew_rows: crewRows,
        recent_rows: playerRows,
        comparable_rows: comparable,
        guidance: buildMitigationGuidance({
            intent: recentContext.intent,
            latest,
            recentRows: playerRows,
            comparableRows: comparable,
            crewRows,
        }),
    };
}

function getCrewSetupSummary(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    const query = nullableText(args.query);
    const playerShip = nullableText(args.player_ship);
    const opponentLevel = args.opponent_level !== undefined && args.opponent_level !== null ? Number(args.opponent_level) : null;
    const days = Math.max(1, Math.min(Number(args.days ?? 90), 3650));
    const limit = clampLimit(Number(args.limit ?? 25), 1, 100);

    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("cb.event_id", client);
        const searchLike = query ? `%${query}%` : null;

        const rows = db.prepare(`
            SELECT
                cb.event_id,
                cb.battle_time,
                cb.player_name,
                cb.ship_name AS player_ship,
                cb.ship_level AS player_ship_level,
                COALESCE(cb.opponent_ship_name, cb.opponent_name) AS displayed_hostile,
                cb.target_family,
                cb.opponent_ship_level AS hostile_level,
                cb.captain_name AS captain,
                cb.bridge_crew,
                cb.below_deck_crew,
                cb.damage_dealt_actual,
                cb.damage_taken_actual,
                cb.net_hull_damage_after_repairs AS net_hull_loss,
                cb.avg_overall_mitigation_pct,
                cb.rounds,
                cb.quality_bucket
            FROM stfc_comparable_battles cb
            WHERE (? IS NULL OR lower(COALESCE(cb.player_name, cb.display_name, '')) LIKE lower(?))
              AND (? IS NULL OR lower(cb.ship_name) LIKE lower(?))
              AND (? IS NULL OR cb.opponent_ship_level = ?)
              AND datetime(cb.battle_time) >= datetime('now', '-' || ? || ' days')
              AND (
                ? IS NULL OR (
                    cb.opponent_ship_name LIKE ?
                    OR cb.target_family LIKE ?
                    OR cb.comparison_key LIKE ?
                    OR cb.ship_name LIKE ?
                    OR cb.bridge_crew LIKE ?
                )
              )
              ${scope.sql}
            ORDER BY cb.battle_time DESC, cb.event_id DESC
            LIMIT ?
        `).all(
            player, likeText(player),
            playerShip, likeText(playerShip),
            opponentLevel, opponentLevel,
            days,
            searchLike, searchLike, searchLike, searchLike, searchLike, searchLike,
            ...scope.params,
            limit
        );

        return {
            filters: { player, query, player_ship: playerShip, opponent_level: opponentLevel, days },
            results_count: rows.length,
            crew_setups: rows
        };
    } finally {
        db.close();
    }
}

/**
 * 2. best_observed_crew (Historical crew ranking tool with officer exclusion)
 */
function getBestObservedCrew(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    const query = nullableText(args.query);
    const playerShip = nullableText(args.player_ship);
    const opponentLevel = args.opponent_level !== undefined && args.opponent_level !== null ? Number(args.opponent_level) : null;
    const excludeOfficers = args.exclude_bridge_officers
        ? String(args.exclude_bridge_officers).split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
        : [];
    const minSample = Math.max(1, Number(args.min_sample ?? 1));
    const metric = nullableText(args.metric) ?? "lowest_net_hull_loss";
    const limit = clampLimit(Number(args.limit ?? 10), 1, 50);

    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("cb.event_id", client);
        const searchLike = query ? `%${query}%` : null;

        let orderByClause = "AVG(cb.net_hull_damage_after_repairs) ASC";
        if (metric === "highest_mitigation") {
            orderByClause = "AVG(cb.avg_overall_mitigation_pct) DESC";
        } else if (metric === "damage_exchange_ratio") {
            orderByClause = "AVG(cb.damage_exchange_ratio) DESC";
        }

        const rows = db.prepare(`
            SELECT
                cb.captain_name AS captain,
                cb.bridge_crew,
                cb.below_deck_crew,
                cb.ship_name AS player_ship,
                cb.target_family,
                cb.opponent_ship_level AS hostile_level,
                COUNT(*) AS sample_size,
                AVG(cb.net_hull_damage_after_repairs) AS avg_net_hull_loss,
                AVG(cb.avg_overall_mitigation_pct) AS avg_mitigation_pct,
                AVG(cb.damage_exchange_ratio) AS avg_exchange_ratio,
                AVG(cb.rounds) AS avg_rounds,
                MIN(cb.battle_time) AS first_seen,
                MAX(cb.battle_time) AS last_seen
            FROM stfc_comparable_battles cb
            WHERE (? IS NULL OR lower(COALESCE(cb.player_name, cb.display_name, '')) LIKE lower(?))
              AND (? IS NULL OR lower(cb.ship_name) LIKE lower(?))
              AND (? IS NULL OR cb.opponent_ship_level = ?)
              AND (
                ? IS NULL OR (
                    cb.opponent_ship_name LIKE ?
                    OR cb.target_family LIKE ?
                    OR cb.comparison_key LIKE ?
                    OR cb.ship_name LIKE ?
                )
              )
              ${scope.sql}
            GROUP BY cb.captain_name, cb.bridge_crew, cb.below_deck_crew, cb.ship_name, cb.target_family, cb.opponent_ship_level
            HAVING COUNT(*) >= ?
            ORDER BY ${orderByClause}, sample_size DESC
        `).all(
            player, likeText(player),
            playerShip, likeText(playerShip),
            opponentLevel, opponentLevel,
            searchLike, searchLike, searchLike, searchLike, searchLike,
            ...scope.params,
            minSample
        ) as Array<Record<string, any>>;

        // Filter out setups containing excluded officers on the bridge or as captain
        const filteredRows = rows.filter(row => {
            if (excludeOfficers.length === 0) return true;
            const fullBridge = `${row.captain ?? ""} ${row.bridge_crew ?? ""}`.toLowerCase();
            return !excludeOfficers.some(officer => fullBridge.includes(officer));
        });

        return {
            filters: {
                player,
                query,
                player_ship: playerShip,
                opponent_level: opponentLevel,
                exclude_bridge_officers: excludeOfficers,
                metric
            },
            total_groups_found: filteredRows.length,
            ranked_crews: filteredRows.slice(0, limit)
        };
    } finally {
        db.close();
    }
}

function getHostileProfile(args: Record<string, unknown>) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const hostile = nullableText(args.hostile);
    const targetFamily = nullableText(args.target_family);
    const level = args.level === undefined || args.level === null ? null : Number(args.level);
    const limit = clampLimit(Number(args.limit ?? 10), 10, 50);
    let comparisonKey: string | null = null;
    const db = openParsedDb();
    try {
        const battleMatches = Number.isFinite(eventId)
            ? db.prepare(`
                SELECT *
                FROM stfc_battle_hostile_matches
                WHERE event_id = ?
              `).all(eventId)
            : db.prepare(`
                SELECT *
                FROM stfc_battle_hostile_matches
                WHERE (? IS NULL OR hostile_name LIKE ? OR hostile_family LIKE ?)
                  AND (? IS NULL OR target_player_id LIKE ?)
                  AND (? IS NULL OR target_level = ?)
                ORDER BY battle_time DESC, event_id DESC
                LIMIT ?
              `).all(
                hostile, likeText(hostile), likeText(hostile),
                targetFamily, likeText(targetFamily),
                level, level,
                limit,
              );

        const matchedHostileIds = [...new Set((battleMatches as any[])
            .map((match) => match.hostile_id)
            .filter((value) => value !== null && value !== undefined && String(value).trim() !== "")
            .map((value) => String(value)))];

        const hostiles = Number.isFinite(eventId) && matchedHostileIds.length
            ? db.prepare(`
                SELECT *
                FROM stfc_hostile_catalog
                WHERE hostile_id IN (${matchedHostileIds.map(() => "?").join(",")})
                ORDER BY level, strength DESC
              `).all(...matchedHostileIds) as any[]
            : db.prepare(`
                SELECT *
                FROM stfc_hostile_catalog
                WHERE (? IS NULL OR hostile_name LIKE ?)
                  AND (? IS NULL OR hostile_family LIKE ?)
                  AND (? IS NULL OR level = ?)
                ORDER BY
                  CASE WHEN lower(hostile_name) = lower(?) THEN 0 ELSE 1 END,
                  level,
                  strength DESC
                LIMIT ?
            `).all(
                hostile, likeText(hostile),
                targetFamily, likeText(targetFamily),
                level, level,
                hostile,
                limit,
            ) as any[];

        const components = hostiles.length
            ? db.prepare(`
                SELECT *
                FROM stfc_hostile_component_catalog
                WHERE hostile_id IN (${hostiles.map(() => "?").join(",")})
                ORDER BY hostile_id, component_index
              `).all(...hostiles.map((row) => row.hostile_id))
            : [];
        const abilities = hostiles.length
            ? db.prepare(`
                SELECT *
                FROM stfc_hostile_ability_catalog
                WHERE hostile_id IN (${hostiles.map(() => "?").join(",")})
                ORDER BY hostile_id, component_id, ability_index
              `).all(...hostiles.map((row) => row.hostile_id))
            : [];

        return { battle_matches: battleMatches, hostiles, components, abilities };
    } finally {
        db.close();
    }
}

function getBattleFacts(eventId: number) {
    const db = openParsedDb();
    try {
        scopeAnalyticsToEvents(db, [eventId]);
        const ships = db.prepare(`
            SELECT *
            FROM stfc_ship_battle_summary
            WHERE event_id = ?
            ORDER BY damage_dealt_actual DESC, damage_taken_actual DESC
        `).all(eventId);
        const repairs = db.prepare(`
            SELECT *
            FROM stfc_hull_repair
            WHERE event_id = ?
            ORDER BY round_num, event_index
            LIMIT 100
        `).all(eventId);
        const officerTriggers = db.prepare(`
            SELECT *
            FROM stfc_officer_trigger_summary
            WHERE event_id = ?
            ORDER BY trigger_count DESC, first_trigger_round ASC
            LIMIT 100
        `).all(eventId);
        const hostileMatch = db.prepare(`
            SELECT *
            FROM stfc_battle_hostile_matches
            WHERE event_id = ?
        `).get(eventId);
        const baseBattle = db.prepare(`
            SELECT
                pb.event_id,
                pb.battle_id,
                pb.battle_time,
                pb.initiator_id,
                pb.target_id,
                COALESCE(bps.inferred_initiator_wins, pb.initiator_wins) AS initiator_wins,
                pb.initiator_wins AS reported_initiator_wins,
                bps.inferred_initiator_wins,
                CAST(pb.rounds AS REAL) AS rounds,
                CAST(pb.sub_rounds AS REAL) AS sub_rounds,
                CAST(pb.attacks AS REAL) AS attacks_reported
            FROM stfc_parsed_battles pb
            LEFT JOIN stfc_battle_player_summary bps ON bps.event_id = pb.event_id
            WHERE pb.event_id = ?
        `).get(eventId) as Record<string, unknown> | undefined;
        const attackSummary = db.prepare(`
            SELECT
                COUNT(*) AS attack_events,
                SUM(actual_damage_taken) AS actual_damage_taken,
                SUM(actual_damage_taken) AS battle_actual_damage_taken,
                SUM(shield_damage_taken) AS shield_damage_taken,
                SUM(hull_damage_taken) AS hull_damage_taken,
                SUM(total_damage_before_mitigation) AS damage_before_mitigation,
                AVG(overall_mitigation_pct) AS avg_overall_mitigation_pct,
                AVG(std_mitigation_pct) AS avg_std_mitigation_pct,
                AVG(iso_mitigation_pct) AS avg_iso_mitigation_pct,
                AVG(apex_mitigation_pct) AS avg_apex_mitigation_pct,
                SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) AS crit_events,
                SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) / NULLIF(CAST(COUNT(*) AS REAL), 0) AS crit_rate
            FROM stfc_attack_mitigation
            WHERE event_id = ?
        `).get(eventId) as Record<string, unknown> | undefined;
        const repairSummary = db.prepare(`
            SELECT
                total_repair,
                repair_events,
                repair_rounds,
                avg_repair_per_round,
                avg_repair_per_repair_round
            FROM stfc_battle_repair_summary
            WHERE event_id = ?
        `).get(eventId) as Record<string, unknown> | undefined;
        const playerSummary = db.prepare(`
            SELECT *
            FROM stfc_battle_player_summary
            WHERE event_id = ?
        `).get(eventId) as Record<string, unknown> | undefined;
        const crew = db.prepare(`
            SELECT CAST(ship_id AS TEXT) AS ship_id, side, fleet_key, slot_index,
                   officer_id, officer_name, officer_rank, officer_level, is_captain, is_bridge
            FROM stfc_parsed_officers
            WHERE event_id = ?
            ORDER BY side, ship_id, is_bridge DESC, slot_index
        `).all(eventId);
        const topShip = [...ships].sort((a: any, b: any) =>
            Number(b?.damage_dealt_actual ?? 0) - Number(a?.damage_dealt_actual ?? 0))[0] as any;
        const battle = baseBattle
            ? {
                ...baseBattle,
                ...(attackSummary ?? {}),
                ...(repairSummary ?? {}),
                ...(playerSummary ?? {}),
                ship_count: ships.length,
                top_damage_dealer: topShip?.display_name ?? null,
                top_damage_dealt: topShip?.damage_dealt_actual ?? 0,
            }
            : null;

        return {
            battle,
            hostile_match: hostileMatch ?? null,
            ships,
            crew,
            repairs,
            officer_triggers: officerTriggers,
        };
    } finally {
        db.close();
    }
}

function getShipBattleSummary(eventId: number) {
    const db = openParsedDb();
    try {
        scopeAnalyticsToEvents(db, [eventId]);
        return db.prepare(`
            SELECT *
            FROM stfc_ship_battle_summary
            WHERE event_id = ?
            ORDER BY damage_dealt_actual DESC, damage_taken_actual DESC
        `).all(eventId);
    } finally {
        db.close();
    }
}

function getAttackMitigation(eventId: number, limit: number) {
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT *
            FROM stfc_attack_mitigation
            WHERE event_id = ?
            ORDER BY round_num, subround_num, event_index
            LIMIT ?
        `).all(eventId, clampLimit(limit, 100, 500));
    } finally {
        db.close();
    }
}

function getOfficerTriggerSummary(eventId: number) {
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT *
            FROM stfc_officer_trigger_summary
            WHERE event_id = ?
            ORDER BY trigger_count DESC, first_trigger_round ASC
        `).all(eventId);
    } finally {
        db.close();
    }
}

function nullableText(value: unknown) {
    const text = String(value ?? "").trim();
    return text ? text : null;
}

function likeText(value: string | null) {
    return value ? `%${value}%` : null;
}

function compactText(value: unknown) {
    return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function editDistance(a: string, b: string) {
    if (a === b) return 0;
    if (!a) return b.length;
    if (!b) return a.length;
    const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    const current = Array.from({ length: b.length + 1 }, () => 0);
    for (let i = 1; i <= a.length; i += 1) {
        current[0] = i;
        for (let j = 1; j <= b.length; j += 1) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
        }
        for (let j = 0; j <= b.length; j += 1) previous[j] = current[j];
    }
    return previous[b.length];
}

function fuzzyScore(query: string | null, values: unknown[]) {
    if (!query) return 50;
    const q = compactText(query);
    if (!q) return 50;
    let best = 0;
    for (const value of values) {
        const text = compactText(value);
        if (!text) continue;
        const words = String(value ?? "")
            .toLowerCase()
            .split(/[^a-z0-9]+/g)
            .filter(Boolean)
            .map(compactText);
        for (const word of words) {
            if (!word) continue;
            const distance = editDistance(q, word);
            const ratio = 1 - distance / Math.max(q.length, word.length, 1);
            if (word === q) best = Math.max(best, 100);
            else if (word.startsWith(q)) best = Math.max(best, 92);
            else if (word.includes(q)) best = Math.max(best, 84);
            else if (distance <= 2 || ratio >= 0.72) best = Math.max(best, Math.round(86 * ratio));
        }
        if (text === q) best = Math.max(best, 100);
        else if (text.startsWith(q)) best = Math.max(best, 92);
        else if (text.includes(q)) best = Math.max(best, 84);
        else {
            const comparable = text.slice(0, Math.max(q.length + 2, Math.min(text.length, q.length + 6)));
            const distance = editDistance(q, comparable);
            const ratio = 1 - distance / Math.max(q.length, comparable.length, 1);
            if (distance <= 2 || ratio >= 0.72) best = Math.max(best, Math.round(70 * ratio));
        }
    }
    return best;
}

function compactNumber(value: unknown) {
    const number = Number(value ?? 0);
    if (!Number.isFinite(number)) return "0";
    const abs = Math.abs(number);
    if (abs >= 1_000_000_000_000) return `${(number / 1_000_000_000_000).toFixed(2)}T`;
    if (abs >= 1_000_000_000) return `${(number / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `${(number / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `${(number / 1_000).toFixed(1)}K`;
    return `${Math.round(number)}`;
}

function oneLine(text: string, max = 440) {
    const clean = text.replace(/\s+/g, " ").trim();
    return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 3)).trim()}...`;
}

function isVgerText(value: string | null) {
    const text = String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    return text.includes("vger") || text.includes("solomada");
}

function normalizeEncounterFilters(filters: {
    encounterFamily: string | null;
    targetFamily: string | null;
    opponent?: string | null;
}): { encounterFamily: string | null; targetFamily: string | null; opponent: string | null } {
    return {
        encounterFamily: filters.encounterFamily,
        targetFamily: filters.targetFamily,
        opponent: filters.opponent ?? null,
    };
}

function normalizePlayerDisplayName(value: unknown) {
    return String(value ?? "")
        .trim()
        .replace(/^\[[^\]]+\]\s*/, "")
        .replace(/\s+/g, " ")
        .toLowerCase();
}

function inferQuestionIntent(question: string) {
    const q = question.toLowerCase();
    if (/\b(can|could|will)\b.*\b(kill|farm|survive|beat)\b/.test(q) || q.includes("farmable")) return "can_farm";
    if (q.includes("latest") || q.includes("last battle") || q.includes("recent battle")) return "latest_battle";
    if (q.includes("trigger") || q.includes("fired") || q.includes("proc")) return "officer_triggers";
    if (q.includes("best crew") || q.includes("what crew") || q.includes("crew recommend")) return "crew_recommendation";
    if (q.includes("armada") || q.includes("solomada")) return "armada_summary";
    if (q.includes("damage") || q.includes("mitigation") || q.includes("repair")) return "damage_summary";
    return "battle_evidence";
}

function resolveQuestionEntities(question: string) {
    const text = String(question ?? "");
    const q = text.toLowerCase();
    const compact = compactText(q);
    const warnings: string[] = [];

    const rawTarget = q.match(/\bmar[_-]?(\d{1,3})\b/i);
    const explicitLevel =
        rawTarget?.[1] ??
        q.match(/\b(?:l|lvl|level)\s*([0-9]{1,3})\b/i)?.[1] ??
        q.match(/\b([0-9]{1,3})\s*(?:veil|vger|v'ger|hostile|armada|qa|quantum)\b/i)?.[1] ??
        null;

    let ship: string | null = null;
    if (compact.includes("vengeance") || /\bven\b/.test(q)) ship = "U.S.S. Vengeance";
    else if (compact.includes("revenant")) ship = "SS Revenant";
    else if (compact.includes("dauntless")) ship = "Dauntless";
    else if (compact.includes("relativity")) ship = "U.S.S. Relativity";
    else if (compact.includes("monaveen")) ship = "Monaveen";
    else if (compact.includes("enterprisee")) ship = "U.S.S. Enterprise-E";

    let targetFamily: string | null = null;
    if (compact.includes("vger")) targetFamily = "v'ger";
    else if (compact.includes("veil")) targetFamily = "veil";
    else if (compact.includes("venari")) targetFamily = "venari";
    else if (compact.includes("quantum") || /\bqa\b/.test(q)) targetFamily = "quantum adjudicator";

    let encounterFamily: string | null = null;
    if (q.includes("solo armada") || q.includes("solomada")) encounterFamily = "armada";
    else if (q.includes("armada")) encounterFamily = "armada";
    else if (q.includes("hostile") || q.includes("farm")) encounterFamily = "hostile";
    else if (q.includes("pvp")) encounterFamily = "pvp";
    else if (q.includes("outpost") || q.includes("station")) encounterFamily = "outpost";

    if (rawTarget && targetFamily) {
        warnings.push(`Raw marker mar_${rawTarget[1]} was found alongside ${targetFamily}; verify whether this is a MAR armada marker or a named target alias.`);
    } else if (rawTarget) {
        warnings.push("mar_## resolved as a raw marker only. Use resolved_hostile_* fields from battle evidence or battle facts before making a final claim.");
    }

    return {
        intent: inferQuestionIntent(text),
        ship,
        target_family: targetFamily,
        raw_target_id: rawTarget ? `mar_${rawTarget[1]}` : null,
        target_level: explicitLevel ? Number(explicitLevel) : null,
        encounter_family: encounterFamily,
        solo_or_group: q.includes("solo") ? "solo" : q.includes("group") ? "group" : null,
        normalized_player: null,
        warnings,
    };
}

function getObservedCrewPerformance(args: Record<string, unknown>, client?: McpApiClient) {
    const ship = nullableText(args.ship);
    let opponent = nullableText(args.opponent);
    const captain = nullableText(args.captain);
    const bridge = nullableText(args.bridge_contains);
    const battleType = nullableText(args.battle_type);
    let encounterFamily = nullableText(args.encounter_family);
    let targetFamily = nullableText(args.target_family);
    const soloOrGroup = nullableText(args.solo_or_group);
    const minSample = Math.max(1, Number(args.min_sample ?? 1));
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily, opponent } = normalizeEncounterFilters({ encounterFamily, targetFamily, opponent }));
    const key = hostileKey(opponent) ?? hostileKey(targetFamily);
    const scope = mcpEventIdScope("cb.event_id", client);
    // Exact target selection occurs before the expensive aggregate views.
    const window = key ? battleWindow(key,mcpEventScope("e",client),200) : analyticsFilterQuery(args);
    if (hostileKey(opponent)) opponent = null;
    if (hostileKey(targetFamily)) targetFamily = null;
    return battleReads.query({path:PARSED_DB_PATH, scope:window,
        sql: `
            SELECT
              comparison_key,
              encounter_type,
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
              COUNT(DISTINCT COALESCE(player_id, display_name, player_name)) AS player_count,
              MIN(battle_time) AS first_seen,
              MAX(battle_time) AS last_seen,
              AVG(rounds) AS avg_rounds,
              AVG(damage_dealt_per_round) AS avg_damage_dealt_per_round,
              AVG(damage_taken_per_round) AS avg_damage_taken_per_round,
              AVG(damage_exchange_ratio) AS avg_damage_exchange_ratio,
              AVG(avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
              AVG(crit_rate_dealt) AS avg_crit_rate_dealt,
              AVG(hull_repair_per_round) AS avg_hull_repair_per_round,
              AVG(quality_score) AS avg_quality_score
            FROM stfc_comparable_battles cb
            WHERE (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR COALESCE(opponent_ship_name, opponent_name, '') LIKE ?)
              AND (? IS NULL OR captain_name LIKE ?)
              AND (? IS NULL OR bridge_crew LIKE ?)
              AND (? IS NULL OR battle_type = ?)
              AND (? IS NULL OR encounter_family = ?)
              AND (? IS NULL OR target_family LIKE ?)
              AND (? IS NULL OR solo_or_group = ?)
              AND quality_bucket IN ('good', 'partial')
              ${scope.sql}
            GROUP BY
              comparison_key,
              encounter_type,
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
              below_deck_crew
            HAVING COUNT(*) >= ?
            ORDER BY
              sample_size DESC,
              avg_damage_exchange_ratio DESC,
              avg_damage_dealt_per_round DESC
            LIMIT ?
        `,params:[
            ship, likeText(ship),
            opponent, likeText(opponent),
            captain, likeText(captain),
            bridge, likeText(bridge),
            battleType, battleType,
            encounterFamily, encounterFamily,
            targetFamily, likeText(targetFamily),
            soloOrGroup, soloOrGroup,
            ...scope.params,
            minSample,
            limit,
        ]});
}

function getOfficerObservedImpact(args: Record<string, unknown>, client?: McpApiClient) {
    const officer = nullableText(args.officer);
    const ship = nullableText(args.ship);
    let opponent = nullableText(args.opponent);
    const role = nullableText(args.role);
    const battleType = nullableText(args.battle_type);
    let encounterFamily = nullableText(args.encounter_family);
    let targetFamily = nullableText(args.target_family);
    const soloOrGroup = nullableText(args.solo_or_group);
    const minSample = Math.max(1, Number(args.min_sample ?? 1));
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily, opponent } = normalizeEncounterFilters({ encounterFamily, targetFamily, opponent }));
    const db = openParsedDb();
    try {
        scopeAnalyticsForFilters(db, args);
        if (mcpEventIdScope("event_id", client).sql && !client?.can_write_mcp) {
            return {
                error: "officer_observed_impact currently uses a global aggregate view without event-level alliance scope.",
                next_step: "Use officer_recommendation_context for a scoped battle-level recommendation packet, or grant can_write_mcp only to the owner token.",
            };
        }
        return db.prepare(`
            SELECT *
            FROM stfc_officer_observed_impact
            WHERE (? IS NULL OR officer_name LIKE ?)
              AND (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR COALESCE(opponent_ship_name, opponent_name, '') LIKE ?)
              AND (? IS NULL OR officer_role = ?)
              AND (? IS NULL OR battle_type = ?)
              AND (? IS NULL OR encounter_family = ?)
              AND (? IS NULL OR target_family LIKE ?)
              AND (? IS NULL OR solo_or_group = ?)
              AND sample_size >= ?
            ORDER BY
              sample_size DESC,
              avg_damage_exchange_ratio DESC,
              avg_trigger_count DESC
            LIMIT ?
        `).all(
            officer, likeText(officer),
            ship, likeText(ship),
            opponent, likeText(opponent),
            role, role,
            battleType, battleType,
            encounterFamily, encounterFamily,
            targetFamily, likeText(targetFamily),
            soloOrGroup, soloOrGroup,
            minSample,
            limit,
        );
    } finally {
        db.close();
    }
}

function getCrewChangeComparison(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    if (!player) {
        throw new Error("crew_change_comparison requires player.");
    }
    const ship = nullableText(args.ship);
    let targetFamily = nullableText(args.target_family);
    let encounterFamily = nullableText(args.encounter_family);
    const changedRole = nullableText(args.changed_role);
    const officer = nullableText(args.officer);
    const days = Math.max(1, Math.min(Number(args.days ?? 90), 3650));
    const minSample = Math.max(1, Math.min(Number(args.min_sample ?? 2), 1000));
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily } = normalizeEncounterFilters({ encounterFamily, targetFamily }));

    const db = openParsedDb();
    try {
        scopeAnalyticsForFilters(db, args);
        const scope = mcpEventIdScope("event_id", client);
        const rows = db.prepare(`
            SELECT
              event_id,
              battle_time,
              player_id,
              COALESCE(player_name, display_name, player_id) AS player_name,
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
              captain_id,
              slot_captain_name,
              bridge_left_id,
              bridge_left_name,
              bridge_right_id,
              bridge_right_name,
              below_deck_1_id,
              below_deck_1_name,
              below_deck_2_id,
              below_deck_2_name,
              below_deck_3_id,
              below_deck_3_name,
              below_deck_4_id,
              below_deck_4_name,
              below_deck_5_id,
              below_deck_5_name,
              below_deck_6_id,
              below_deck_6_name,
              below_deck_7_id,
              below_deck_7_name,
              crew_signature,
              rounds,
              damage_dealt_per_round,
              damage_taken_per_round,
              damage_exchange_ratio,
              avg_overall_mitigation_pct,
              crit_rate_dealt,
              hull_repair_per_round,
              net_hull_damage_after_repairs,
              quality_bucket,
              quality_score
            FROM stfc_positional_crew_loadouts
            WHERE COALESCE(player_name, display_name, player_id, '') LIKE ?
              AND (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR target_family LIKE ?)
              AND (? IS NULL OR encounter_family = ?)
              AND datetime(battle_time) >= datetime('now', '-' || ? || ' days')
              AND quality_bucket IN ('good', 'partial')
              AND crew_slot_count >= 3
              ${scope.sql}
            ORDER BY battle_time DESC, event_id DESC
            LIMIT 5000
        `).all(
            likeText(player),
            ship, likeText(ship),
            targetFamily, likeText(targetFamily),
            encounterFamily, encounterFamily,
            days,
            ...scope.params,
        ) as Array<Record<string, any>>;

        const slotDefs = [
            ["captain", "captain_id", "slot_captain_name", "captain"],
            ["bridge_left", "bridge_left_id", "bridge_left_name", "bridge"],
            ["bridge_right", "bridge_right_id", "bridge_right_name", "bridge"],
            ["below_deck_1", "below_deck_1_id", "below_deck_1_name", "below_deck"],
            ["below_deck_2", "below_deck_2_id", "below_deck_2_name", "below_deck"],
            ["below_deck_3", "below_deck_3_id", "below_deck_3_name", "below_deck"],
            ["below_deck_4", "below_deck_4_id", "below_deck_4_name", "below_deck"],
            ["below_deck_5", "below_deck_5_id", "below_deck_5_name", "below_deck"],
            ["below_deck_6", "below_deck_6_id", "below_deck_6_name", "below_deck"],
            ["below_deck_7", "below_deck_7_id", "below_deck_7_name", "below_deck"],
        ] as const;
        const metricFields = [
            "rounds",
            "damage_dealt_per_round",
            "damage_taken_per_round",
            "damage_exchange_ratio",
            "avg_overall_mitigation_pct",
            "crit_rate_dealt",
            "hull_repair_per_round",
            "net_hull_damage_after_repairs",
            "quality_score",
        ] as const;
        const groups = new Map<string, { rows: Array<Record<string, any>>; sample: Record<string, any> }>();
        for (const row of rows) {
            const key = `${row.comparison_key}\u001f${row.player_id ?? row.player_name}\u001f${row.crew_signature}`;
            const group = groups.get(key);
            if (group) {
                group.rows.push(row);
            } else {
                groups.set(key, { rows: [row], sample: row });
            }
        }
        const cohorts = [...groups.values()]
            .filter((group) => group.rows.length >= minSample)
            .map((group) => {
                const averages: Record<string, number | null> = {};
                for (const field of metricFields) {
                    const values = group.rows
                        .filter((row) => row[field] !== null && row[field] !== undefined)
                        .map((row) => Number(row[field]))
                        .filter(Number.isFinite);
                    averages[field] = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
                }
                return {
                    sample: group.sample,
                    rows: group.rows,
                    averages,
                    first_seen: group.rows.reduce((min, row) => String(row.battle_time) < min ? String(row.battle_time) : min, String(group.rows[0].battle_time)),
                    last_seen: group.rows.reduce((max, row) => String(row.battle_time) > max ? String(row.battle_time) : max, String(group.rows[0].battle_time)),
                };
            });

        const comparisons: Array<Record<string, unknown>> = [];
        for (let i = 0; i < cohorts.length; i += 1) {
            for (let j = i + 1; j < cohorts.length; j += 1) {
                const left = cohorts[i];
                const right = cohorts[j];
                if (left.sample.comparison_key !== right.sample.comparison_key) continue;
                if ((left.sample.player_id ?? left.sample.player_name) !== (right.sample.player_id ?? right.sample.player_name)) continue;
                const changes = slotDefs.filter(([, idField]) => String(left.sample[idField] ?? "") !== String(right.sample[idField] ?? ""));
                if (changes.length !== 1) continue;
                const [slot, idField, nameField, role] = changes[0];
                if (changedRole && changedRole !== role && changedRole !== slot) continue;
                const leftOfficer = String(left.sample[nameField] ?? left.sample[idField] ?? "empty");
                const rightOfficer = String(right.sample[nameField] ?? right.sample[idField] ?? "empty");
                if (officer && !leftOfficer.toLowerCase().includes(officer.toLowerCase()) && !rightOfficer.toLowerCase().includes(officer.toLowerCase())) continue;

                const [baseline, variant] = left.last_seen <= right.last_seen ? [left, right] : [right, left];
                const deltas: Record<string, number | null> = {};
                const deltaPct: Record<string, number | null> = {};
                for (const field of metricFields) {
                    const before = baseline.averages[field];
                    const after = variant.averages[field];
                    deltas[field] = before === null || after === null ? null : after - before;
                    deltaPct[field] = before === null || after === null || before === 0 ? null : ((after - before) / Math.abs(before)) * 100;
                }
                comparisons.push({
                    comparison_key: baseline.sample.comparison_key,
                    player_name: baseline.sample.player_name,
                    encounter_family: baseline.sample.encounter_family,
                    target_family: baseline.sample.target_family,
                    solo_or_group: baseline.sample.solo_or_group,
                    ship_name: baseline.sample.ship_name,
                    ship_level: baseline.sample.ship_level,
                    fleet_grade: baseline.sample.fleet_grade,
                    opponent_name: baseline.sample.opponent_ship_name ?? baseline.sample.opponent_name,
                    opponent_level: baseline.sample.opponent_ship_level,
                    changed_slot: slot,
                    changed_role: role,
                    baseline_officer: baseline.sample[nameField] ?? baseline.sample[idField] ?? "empty",
                    variant_officer: variant.sample[nameField] ?? variant.sample[idField] ?? "empty",
                    baseline_sample_size: baseline.rows.length,
                    variant_sample_size: variant.rows.length,
                    baseline_first_seen: baseline.first_seen,
                    baseline_last_seen: baseline.last_seen,
                    variant_first_seen: variant.first_seen,
                    variant_last_seen: variant.last_seen,
                    baseline_event_ids: baseline.rows.slice(0, 20).map((row) => row.event_id),
                    variant_event_ids: variant.rows.slice(0, 20).map((row) => row.event_id),
                    baseline_averages: baseline.averages,
                    variant_averages: variant.averages,
                    deltas,
                    delta_percent: deltaPct,
                });
            }
        }
        comparisons.sort((a: any, b: any) =>
            (b.baseline_sample_size + b.variant_sample_size) - (a.baseline_sample_size + a.variant_sample_size)
            || String(b.variant_last_seen).localeCompare(String(a.variant_last_seen))
        );
        return {
            filters: { player, ship, target_family: targetFamily, encounter_family: encounterFamily, changed_role: changedRole, officer, days, min_sample: minSample },
            source_rows: rows.length,
            qualifying_loadout_cohorts: cohorts.length,
            comparison_count: comparisons.length,
            comparisons: comparisons.slice(0, limit),
            interpretation: "Each result holds player, ship, level/grade, encounter, target family/level, solo/group mode, and every other officer slot constant. Deltas are variant minus baseline. This is observational evidence, not proof of causation.",
        };
    } finally {
        db.close();
    }
}

function getOfficerRecommendationContext(args: Record<string, unknown>, client?: McpApiClient) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const player = nullableText(args.player);
    let ship = nullableText(args.ship);
    let opponent = nullableText(args.opponent);
    const officer = nullableText(args.officer);
    let encounterFamily = nullableText(args.encounter_family);
    let targetFamily = nullableText(args.target_family);
    const soloOrGroupArg = nullableText(args.solo_or_group);
    let soloOrGroup = soloOrGroupArg;
    const minSample = Math.max(1, Number(args.min_sample ?? 2));
    const limit = clampLimit(Number(args.limit ?? 10), 10, 50);
    let comparisonKey: string | null = null;

    if (eventId !== null && !Number.isFinite(eventId)) {
        throw new Error("officer_recommendation_context event_id must be an integer when provided.");
    }

    const db = openParsedDb();
    try {
        scopeAnalyticsForFilters(db, { ship, opponent, target_family: targetFamily });
        const battleScope = mcpEventIdScope("event_id", client);
        const officerScope = mcpEventIdScope("po.event_id", client);
        const useScopedAggregates = Boolean(mcpEventIdScope("event_id", client).sql && !client?.can_write_mcp);
        const currentBattleRows = eventId === null
            ? []
            : db.prepare(`
                SELECT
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
                  attacks_dealt,
                  attacks_taken,
                  damage_dealt_actual,
                  damage_taken_actual,
                  damage_exchange_ratio,
                  avg_overall_mitigation_pct,
                  crit_rate_dealt,
                  hull_repair_per_round,
                  opponent_name,
                  opponent_player_id,
                  opponent_ship_name,
                  opponent_ship_level,
                  opponent_hull_id,
                  opponent_fleet_grade,
                  battle_type,
                  encounter_family,
                  target_family,
                  solo_or_group,
                  rounds,
                  captain_name,
                  bridge_crew,
                  below_deck_crew,
                  comparison_key
                FROM stfc_comparable_battles
                WHERE event_id = ?
                  AND (? IS NULL OR COALESCE(display_name, player_name, player_id, '') LIKE ?)
                  AND (? IS NULL OR ship_name LIKE ?)
                  ${battleScope.sql}
                ORDER BY
                  CASE WHEN captain_name IS NULL THEN 1 ELSE 0 END,
                  damage_dealt_actual DESC
            `).all(eventId, player, likeText(player), ship, likeText(ship), ...battleScope.params) as Record<string, unknown>[];

        const primaryBattle = currentBattleRows[0];
        ship = ship ?? nullableText(primaryBattle?.ship_name);
        opponent = opponent ?? nullableText(
            (primaryBattle?.opponent_ship_name as string | null | undefined) ??
            (primaryBattle?.opponent_name as string | null | undefined),
        );
        encounterFamily = encounterFamily ?? nullableText(primaryBattle?.encounter_family);
        targetFamily = targetFamily ?? nullableText(primaryBattle?.target_family);
        soloOrGroup = soloOrGroup ?? nullableText(primaryBattle?.solo_or_group);
        comparisonKey = nullableText(primaryBattle?.comparison_key);
        ({ encounterFamily, targetFamily, opponent } = normalizeEncounterFilters({ encounterFamily, targetFamily, opponent }));

        const officerFiringEvidence = eventId === null
            ? []
            : db.prepare(`
                SELECT
                  po.event_id,
                  po.ship_id,
                  COALESCE(ps.player_id, po.player_id) AS player_id,
                  COALESCE(ps.display_name, ps.player_name, po.player_id) AS player_name,
                  po.officer_id,
                  COALESCE(po.officer_name, oac.officer_name) AS officer_name,
                  CASE
                    WHEN po.is_captain = 1 THEN 'captain'
                    WHEN po.is_bridge = 1 THEN 'bridge'
                    ELSE 'below_decks'
                  END AS officer_role,
                  oac.ability_id,
                  oac.ability_name,
                  oac.ability_text,
                  oac.values_json,
                  COALESCE(ts.trigger_count, 0) AS trigger_count,
                  ts.first_trigger_round,
                  ts.last_trigger_round,
                  ts.total_value,
                  CASE
                    WHEN COALESCE(ts.trigger_count, 0) > 0 THEN 'observed_fired'
                    WHEN po.is_captain = 1 OR po.is_bridge = 1 THEN 'not_observed_in_log'
                    ELSE 'below_decks_may_be_passive_or_not_logged'
                  END AS firing_status
                FROM stfc_parsed_officers po
                LEFT JOIN stfc_parsed_ships ps
                  ON ps.event_id = po.event_id
                 AND ps.ship_id = po.ship_id
                LEFT JOIN stfc_officer_ability_catalog oac
                  ON oac.officer_id = po.officer_id
                 AND oac.ability_role = CASE
                    WHEN po.is_captain = 1 THEN 'captain'
                    WHEN po.is_bridge = 1 THEN 'bridge'
                    ELSE 'below_decks'
                  END
                LEFT JOIN stfc_officer_trigger_summary ts
                  ON ts.event_id = po.event_id
                 AND ts.officer_id = po.officer_id
                WHERE po.event_id = ?
                  AND (? IS NULL OR COALESCE(ps.display_name, ps.player_name, ps.player_id, po.player_id, '') LIKE ?)
                  AND (? IS NULL OR COALESCE(po.officer_name, oac.officer_name, CAST(po.officer_id AS TEXT), '') LIKE ?)
                  ${officerScope.sql}
                ORDER BY po.ship_id, po.is_captain DESC, po.is_bridge DESC, COALESCE(po.officer_name, oac.officer_name)
            `).all(eventId, player, likeText(player), officer, likeText(officer), ...officerScope.params);

        const crewNames = [
            ...currentBattleRows.flatMap((row) => [
                nullableText(row.captain_name),
                ...splitCrewNames(row.bridge_crew),
                ...splitCrewNames(row.below_deck_crew),
            ]),
            ...(officerFiringEvidence as Record<string, unknown>[]).map((row) => nullableText(row.officer_name)),
        ].filter((entry): entry is string => Boolean(entry));
        const targetLevel = Number(primaryBattle?.opponent_ship_level);
        const officerCapabilityRules = contextualizeOfficerRules(
            getOfficerCapabilityRules({
                officer,
                encounter_family: encounterFamily,
                target_family: targetFamily,
                target_level: Number.isFinite(targetLevel) ? targetLevel : undefined,
                limit: 100,
            }) as Record<string, any>[],
            {
                officer,
                encounterFamily,
                targetFamily,
                targetLevel: Number.isFinite(targetLevel) ? targetLevel : null,
                crewNames,
            },
        );

        const comparableOfficerImpacts = useScopedAggregates ? [] : db.prepare(`
            SELECT *
            FROM stfc_officer_observed_impact
            WHERE (? IS NULL OR officer_name LIKE ?)
              AND (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR COALESCE(opponent_ship_name, opponent_name, '') LIKE ?)
              AND (? IS NULL OR encounter_family = ?)
              AND (? IS NULL OR target_family LIKE ?)
              AND (? IS NULL OR solo_or_group = ?)
              AND (? IS NULL OR officer_name IN (
                SELECT DISTINCT officer_name
                FROM stfc_parsed_officers
                WHERE event_id = ? AND officer_name IS NOT NULL
              ))
              AND sample_size >= ?
            ORDER BY
              sample_size DESC,
              avg_damage_exchange_ratio DESC,
              avg_trigger_count DESC
            LIMIT ?
        `).all(
            officer, likeText(officer),
            ship, likeText(ship),
            opponent, likeText(opponent),
            encounterFamily, encounterFamily,
            targetFamily, likeText(targetFamily),
            soloOrGroup, soloOrGroup,
            eventId, eventId,
            minSample,
            limit,
        );

        const exactComparableCrews = useScopedAggregates
            ? getEncounterScoreSummary({ comparison_key: comparisonKey, min_sample: minSample, limit }, client)
            : comparisonKey === null
            ? []
            : db.prepare(`
                SELECT *
                FROM stfc_encounter_score_summary
                WHERE comparison_key = ?
                  AND sample_size >= ?
                ORDER BY
                  avg_encounter_score DESC,
                  sample_size DESC,
                  avg_damage_exchange_ratio DESC
                LIMIT ?
            `).all(comparisonKey, minSample, limit);

        const recommendedCrews = useScopedAggregates
            ? getEncounterScoreSummary({ encounter_family: encounterFamily, ship, target_family: targetFamily, opponent, solo_or_group: soloOrGroup, min_sample: minSample, limit }, client)
            : db.prepare(`
            SELECT *
            FROM stfc_encounter_score_summary
            WHERE (? IS NULL OR encounter_family = ?)
              AND (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR target_family LIKE ?)
              AND (? IS NULL OR COALESCE(opponent_ship_name, opponent_name, '') LIKE ?)
              AND (? IS NULL OR solo_or_group = ?)
              AND sample_size >= ?
            ORDER BY
              avg_encounter_score DESC,
              sample_size DESC,
              avg_damage_exchange_ratio DESC
            LIMIT ?
        `).all(
            encounterFamily, encounterFamily,
            ship, likeText(ship),
            targetFamily, likeText(targetFamily),
            opponent, likeText(opponent),
            soloOrGroup, soloOrGroup,
            minSample,
            limit,
        );

        return {
            filters_used: {
                event_id: eventId,
                player,
                ship,
                opponent,
                officer,
                encounter_family: encounterFamily,
                target_family: targetFamily,
                solo_or_group: soloOrGroup,
                min_sample: minSample,
            },
            current_battle_context: currentBattleRows,
            officer_firing_evidence: officerFiringEvidence,
            officer_capability_rules: officerCapabilityRules,
            comparable_officer_impacts: comparableOfficerImpacts,
            exact_comparable_crews: exactComparableCrews,
            recommended_crews: recommendedCrews,
            interpretation_notes: [
                "observed_fired means the parser saw an officer ability event in this battle log.",
                "not_observed_in_log does not always mean the officer failed; some abilities are passive, conditional, or may not emit a distinct event.",
                "officer_capability_rules are explicit caveats for nerfs, level caps, hostile exclusions, and crew combo conflicts; treat matching blocked/limited rules as stronger than generic crew averages.",
            "Use recommended_crews only inside the returned encounter_family/target_family/solo_or_group filters so hostile, armada, PvP, and outpost logic is not mixed.",
            "Prefer recommendations with larger sample_size and recent comparable evidence.",
                ...(useScopedAggregates ? ["Global officer impact aggregates are hidden for alliance-scoped read tokens until rebuilt from event-level rows."] : []),
            ],
        };
    } finally {
        db.close();
    }
}

function getBuildDifferences(args: Record<string, unknown>, client?: McpApiClient) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const player = nullableText(args.player);
    const ship = nullableText(args.ship);
    const opponent = nullableText(args.opponent);
    const comparisonKey = nullableText(args.comparison_key);
    const minSample = Math.max(1, Number(args.min_sample ?? 2));
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            SELECT
              event_id,
              battle_id,
              battle_time,
              side,
              display_name,
              player_id,
              player_name,
              ship_name,
              ship_level,
              fleet_grade,
              opponent_name,
              opponent_ship_name,
              opponent_ship_level,
              captain_name,
              bridge_crew,
              comparable_sample_size,
              offense_rating,
              defense_rating,
              health_rating,
              officer_rating,
              deflector_rating,
              forbidden_tech_rating,
              offense_rating_delta,
              defense_rating_delta,
              health_rating_delta,
              officer_rating_delta,
              deflector_rating_delta,
              forbidden_tech_rating_delta,
              damage_dealt_per_round,
              damage_taken_per_round,
              damage_exchange_ratio,
              damage_dealt_per_round_delta,
              damage_taken_per_round_delta,
              damage_exchange_ratio_delta,
              overall_mitigation_pct_delta,
              crit_rate_dealt_delta,
              hull_repair_per_round_delta,
              comparison_key
            FROM stfc_build_difference_summary
            WHERE (? IS NULL OR event_id = ?)
              AND (? IS NULL OR COALESCE(display_name, player_name, player_id, '') LIKE ?)
              AND (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR COALESCE(opponent_ship_name, opponent_name, '') LIKE ?)
              AND (? IS NULL OR comparison_key = ?)
              AND comparable_sample_size >= ?
              ${scope.sql}
            ORDER BY
              comparable_sample_size DESC,
              ABS(COALESCE(damage_exchange_ratio_delta, 0)) DESC,
              battle_time DESC
            LIMIT ?
        `).all(
            eventId, eventId,
            player, likeText(player),
            ship, likeText(ship),
            opponent, likeText(opponent),
            comparisonKey, comparisonKey,
            minSample,
            ...scope.params,
            limit,
        );
    } finally {
        db.close();
    }
}

function getEncounterScoreSummary(args: Record<string, unknown>, client?: McpApiClient) {
    const comparisonKey = nullableText(args.comparison_key);
    let encounterFamily = nullableText(args.encounter_family);
    const ship = nullableText(args.ship);
    let targetFamily = nullableText(args.target_family);
    let opponent = nullableText(args.opponent);
    const captain = nullableText(args.captain);
    const bridge = nullableText(args.bridge_contains);
    const soloOrGroup = nullableText(args.solo_or_group);
    const minSample = Math.max(1, Number(args.min_sample ?? 1));
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily, opponent } = normalizeEncounterFilters({ encounterFamily, targetFamily, opponent }));
    const db = openParsedDb();
    try {
        scopeAnalyticsForFilters(db, args);
        const scope = mcpEventIdScope("cb.event_id", client);
        return db.prepare(`
            SELECT
              cb.comparison_key,
              cb.encounter_type,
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
              cb.captain_name,
              cb.bridge_crew,
              cb.below_deck_crew,
              COUNT(*) AS sample_size,
              COUNT(DISTINCT COALESCE(cb.player_id, cb.display_name, cb.player_name)) AS player_count,
              MIN(cb.battle_time) AS first_seen,
              MAX(cb.battle_time) AS last_seen,
              AVG(cb.rounds) AS avg_rounds,
              AVG(cb.damage_dealt_per_round) AS avg_damage_dealt_per_round,
              AVG(cb.damage_taken_per_round) AS avg_damage_taken_per_round,
              AVG(cb.damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
              AVG(cb.damage_taken_per_attack) AS avg_damage_taken_per_attack,
              AVG(cb.damage_exchange_ratio) AS avg_damage_exchange_ratio,
              AVG(cb.avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
              AVG(cb.crit_rate_dealt) AS avg_crit_rate_dealt,
              AVG(cb.hull_repair_per_round) AS avg_hull_repair_per_round,
              AVG(cb.encounter_score) AS avg_encounter_score,
              GROUP_CONCAT(DISTINCT cb.score_basis) AS score_basis
            FROM stfc_encounter_scored_battles cb
            WHERE (? IS NULL OR cb.comparison_key = ?)
              AND (? IS NULL OR cb.encounter_family = ?)
              AND (? IS NULL OR cb.ship_name LIKE ?)
              AND (? IS NULL OR cb.target_family LIKE ?)
              AND (? IS NULL OR COALESCE(cb.opponent_ship_name, cb.opponent_name, '') LIKE ?)
              AND (? IS NULL OR cb.captain_name LIKE ?)
              AND (? IS NULL OR cb.bridge_crew LIKE ?)
              AND (? IS NULL OR cb.solo_or_group = ?)
              AND cb.quality_bucket IN ('good', 'partial')
              ${scope.sql}
            GROUP BY
              cb.comparison_key,
              cb.encounter_type,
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
              cb.captain_name,
              cb.bridge_crew,
              cb.below_deck_crew
            HAVING COUNT(*) >= ?
            ORDER BY
              avg_encounter_score DESC,
              sample_size DESC,
              avg_damage_exchange_ratio DESC
            LIMIT ?
        `).all(
            comparisonKey, comparisonKey,
            encounterFamily, encounterFamily,
            ship, likeText(ship),
            targetFamily, likeText(targetFamily),
            opponent, likeText(opponent),
            captain, likeText(captain),
            bridge, likeText(bridge),
            soloOrGroup, soloOrGroup,
            ...scope.params,
            minSample,
            limit,
        );
    } finally {
        db.close();
    }
}

function getBattleQuality(args: Record<string, unknown>, client?: McpApiClient) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const bucket = nullableText(args.quality_bucket);
    const minScore = args.min_quality_score === undefined || args.min_quality_score === null
        ? null
        : Number(args.min_quality_score);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    const db = openParsedDb();
    try {
        if (eventId !== null && Number.isFinite(eventId)) scopeAnalyticsToEvents(db, [eventId]);
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            SELECT *
            FROM stfc_battle_quality
            WHERE (? IS NULL OR event_id = ?)
              AND (? IS NULL OR quality_bucket = ?)
              AND (? IS NULL OR quality_score >= ?)
              ${scope.sql}
            ORDER BY event_id DESC
            LIMIT ?
        `).all(
            eventId, eventId,
            bucket, bucket,
            minScore, minScore,
            ...scope.params,
            limit,
        );
    } finally {
        db.close();
    }
}

function getHostileKillCount(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    if (!player) {
        throw new Error("hostile_kill_count requires player.");
    }

    const days = Math.max(1, Math.min(Number(args.days ?? 7), 365));
    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            WITH matching AS (
              SELECT DISTINCT
                event_id,
                battle_time,
                COALESCE(analytics_initiator_wins, 0) AS analytics_initiator_wins
              FROM stfc_battle_quality
              WHERE battle_type = 'hostile'
                AND lower(COALESCE(initiator_name, '')) LIKE lower(?)
                AND datetime(battle_time) >= datetime('now', ?)
                ${scope.sql}
            )
            SELECT
              ? AS player,
              ? AS days,
              COUNT(DISTINCT CASE WHEN analytics_initiator_wins = 1 THEN event_id END) AS hostile_kills,
              MIN(battle_time) AS first_battle_time,
              MAX(battle_time) AS last_battle_time,
              COUNT(DISTINCT CASE WHEN analytics_initiator_wins = 0 THEN event_id END) AS distinct_hostile_losses,
              'battle_type=hostile; analytics_initiator_wins=1; distinct event_id; rolling SQLite now window' AS count_basis
            FROM matching
        `).get(likeText(player), `-${days} days`, ...scope.params, player, days);
    } finally {
        db.close();
    }
}

function getHostileRepSummary(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    if (!player) {
        throw new Error("hostile_rep_summary requires player.");
    }

    const days = Math.max(1, Math.min(Number(args.days ?? 7), 365));
    const faction = nullableText(args.faction);
    const target = nullableText(args.target);
    const db = openParsedDb();
    const scope = mcpEventIdScope("event_id", client);
    const params = [
        likeText(player),
        `-${days} days`,
        faction,
        likeText(faction),
        likeText(faction),
        target,
        likeText(target),
        likeText(target),
        likeText(target),
    ];
    const where = `
        WHERE lower(COALESCE(player_name, player_id, '')) LIKE lower(?)
          AND datetime(battle_time) >= datetime('now', ?)
          AND (? IS NULL OR COALESCE(faction_name, resource_name, CAST(resource_id AS TEXT), '') LIKE ? OR COALESCE(resource_name, faction_name, CAST(resource_id AS TEXT), '') LIKE ?)
          AND (? IS NULL OR COALESCE(target_name, '') LIKE ? OR COALESCE(target_family, '') LIKE ? OR COALESCE(hostile_key, '') LIKE ?)
          ${scope.sql}
    `;

    try {
        const totals = db.prepare(`
            SELECT
              ? AS player,
              ? AS days,
              COUNT(DISTINCT event_id) AS battle_count,
              COUNT(*) AS reputation_row_count,
              SUM(CASE WHEN direction = 'gained' OR amount > 0 THEN amount ELSE 0 END) AS reputation_gained,
              SUM(CASE WHEN direction = 'lost' OR amount < 0 THEN ABS(amount) ELSE 0 END) AS reputation_lost,
              SUM(amount) AS net_reputation,
              MIN(battle_time) AS first_battle_time,
              MAX(battle_time) AS last_battle_time,
              'stfc_hostile_rep_gains; rolling SQLite now window; gained/lost kept separate; net=sum(amount)' AS count_basis
            FROM stfc_hostile_rep_gains
            ${where}
        `).get(player, days, ...params, ...scope.params);

        const byReputation = db.prepare(`
            SELECT
              COALESCE(faction_name, resource_name, CAST(resource_id AS TEXT), 'unknown') AS reputation,
              COALESCE(faction_name, 'unknown') AS faction_name,
              COALESCE(resource_name, CAST(resource_id AS TEXT), 'unknown') AS resource_name,
              resource_id,
              COUNT(DISTINCT event_id) AS battle_count,
              COUNT(*) AS reputation_row_count,
              SUM(CASE WHEN direction = 'gained' OR amount > 0 THEN amount ELSE 0 END) AS reputation_gained,
              SUM(CASE WHEN direction = 'lost' OR amount < 0 THEN ABS(amount) ELSE 0 END) AS reputation_lost,
              SUM(amount) AS net_reputation,
              MIN(battle_time) AS first_battle_time,
              MAX(battle_time) AS last_battle_time
            FROM stfc_hostile_rep_gains
            ${where}
            GROUP BY reputation, faction_name, resource_name, resource_id
            ORDER BY net_reputation DESC, reputation_gained DESC
        `).all(...params, ...scope.params);

        const byTarget = db.prepare(`
            SELECT
              COALESCE(target_family, target_name, hostile_key, 'unknown') AS target_family,
              COALESCE(target_name, target_family, hostile_key, 'unknown') AS target_name,
              target_level,
              COUNT(DISTINCT event_id) AS battle_count,
              SUM(CASE WHEN direction = 'gained' OR amount > 0 THEN amount ELSE 0 END) AS reputation_gained,
              SUM(CASE WHEN direction = 'lost' OR amount < 0 THEN ABS(amount) ELSE 0 END) AS reputation_lost,
              SUM(amount) AS net_reputation
            FROM stfc_hostile_rep_gains
            ${where}
            GROUP BY target_family, target_name, target_level
            ORDER BY net_reputation DESC, battle_count DESC
            LIMIT 25
        `).all(...params, ...scope.params);

        return {
            player,
            days,
            faction,
            target,
            totals,
            by_reputation: byReputation,
            top_targets: byTarget,
        };
    } finally {
        db.close();
    }
}

function getGroupArmadas(args: Record<string, unknown>, client?: McpApiClient) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const player = nullableText(args.player);
    const target = nullableText(args.target);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            SELECT *
            FROM stfc_group_armada_summary
            WHERE (? IS NULL OR event_id = ?)
              AND (? IS NULL OR armada_target_name LIKE ? OR armada_target_family LIKE ?)
              AND (? IS NULL OR event_id IN (
                SELECT event_id
                FROM stfc_group_armada_participants
                WHERE COALESCE(player_name, display_name, '') LIKE ?
              ))
              ${scope.sql}
            ORDER BY battle_time DESC, event_id DESC
            LIMIT ?
        `).all(
            eventId, eventId,
            target, likeText(target), likeText(target),
            player, likeText(player),
            ...scope.params,
            limit,
        );
    } finally {
        db.close();
    }
}

function getGroupArmadaParticipants(args: Record<string, unknown>, client?: McpApiClient) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const player = nullableText(args.player);
    const target = nullableText(args.target);
    const limit = clampLimit(Number(args.limit ?? 50), 50, 500);
    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            SELECT *
            FROM stfc_group_armada_participants
            WHERE (? IS NULL OR event_id = ?)
              AND (? IS NULL OR COALESCE(player_name, display_name, '') LIKE ?)
              AND (? IS NULL OR armada_target_name LIKE ? OR armada_target_family LIKE ?)
              ${scope.sql}
            ORDER BY battle_time DESC, event_id DESC, participant_rank_by_damage ASC
            LIMIT ?
        `).all(
            eventId, eventId,
            player, likeText(player),
            target, likeText(target), likeText(target),
            ...scope.params,
            limit,
        );
    } finally {
        db.close();
    }
}

function getComparisonGroups(args: Record<string, unknown>, client?: McpApiClient) {
    const comparisonKey = nullableText(args.comparison_key);
    let encounterFamily = nullableText(args.encounter_family);
    const ship = nullableText(args.ship);
    let targetFamily = nullableText(args.target_family);
    const soloOrGroup = nullableText(args.solo_or_group);
    const minUsable = Math.max(1, Number(args.min_usable_samples ?? 1));
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily } = normalizeEncounterFilters({ encounterFamily, targetFamily }));
    const db = openParsedDb();
    try {
        scopeAnalyticsForFilters(db, args);
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            SELECT
              comparison_key,
              encounter_type,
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
              COUNT(*) AS sample_size,
              SUM(CASE WHEN quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) AS usable_samples,
              AVG(encounter_score) AS avg_encounter_score,
              AVG(damage_exchange_ratio) AS avg_damage_exchange_ratio,
              AVG(damage_dealt_per_round) AS avg_damage_dealt_per_round,
              AVG(damage_taken_per_round) AS avg_damage_taken_per_round,
              MIN(battle_time) AS first_seen,
              MAX(battle_time) AS last_seen,
              CASE
                WHEN SUM(CASE WHEN quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) >= 10 THEN 'strong'
                WHEN SUM(CASE WHEN quality_bucket IN ('good', 'partial') THEN 1 ELSE 0 END) >= 3 THEN 'medium'
                ELSE 'thin'
              END AS evidence_level
            FROM stfc_encounter_scored_battles
            WHERE (? IS NULL OR comparison_key = ?)
              AND (? IS NULL OR encounter_family = ?)
              AND (? IS NULL OR ship_name LIKE ?)
              AND (? IS NULL OR target_family LIKE ?)
              AND (? IS NULL OR solo_or_group = ?)
              ${scope.sql}
            GROUP BY
              comparison_key,
              encounter_type,
              battle_type,
              encounter_family,
              target_family,
              solo_or_group,
              ship_name,
              ship_level,
              fleet_grade,
              opponent_name,
              opponent_ship_name,
              opponent_ship_level
            HAVING usable_samples >= ?
            ORDER BY
              usable_samples DESC,
              evidence_level ASC,
              avg_encounter_score DESC
            LIMIT ?
        `).all(
            comparisonKey, comparisonKey,
            encounterFamily, encounterFamily,
            ship, likeText(ship),
            targetFamily, likeText(targetFamily),
            soloOrGroup, soloOrGroup,
            ...scope.params,
            minUsable,
            limit,
        );
    } finally {
        db.close();
    }
}

function getPlayerShipBaseline(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    const ship = nullableText(args.ship);
    let encounterFamily = nullableText(args.encounter_family);
    let targetFamily = nullableText(args.target_family);
    const soloOrGroup = nullableText(args.solo_or_group);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily } = normalizeEncounterFilters({ encounterFamily, targetFamily }));
    if (!player && !ship) {
        throw new Error("player_ship_baseline requires player or ship to avoid an expensive full-database baseline scan.");
    }
    const db = openParsedDb();
    try {
        scopeAnalyticsForFilters(db, args);
        const scope = mcpEventIdScope("event_id", client);
        return db.prepare(`
            WITH filtered AS (
              SELECT
                cb.*,
                hm.hostile_name AS resolved_hostile_name,
                hm.hostile_family AS resolved_hostile_family,
                hm.hostile_level AS resolved_hostile_level,
                hm.match_method AS hostile_match_method,
                hm.exact_hp_match AS exact_hp_match,
                COALESCE(hm.hostile_family, cb.target_family) AS effective_target_family
              FROM stfc_encounter_scored_battles cb
              LEFT JOIN stfc_battle_hostile_matches hm
                ON hm.event_id = cb.event_id
              WHERE (? IS NULL OR COALESCE(cb.display_name, cb.player_name, cb.player_id, '') LIKE ?)
                AND (? IS NULL OR cb.ship_name LIKE ?)
                AND (? IS NULL OR cb.encounter_family = ?)
                AND (? IS NULL OR COALESCE(hm.hostile_family, cb.target_family, '') LIKE ?)
                AND (? IS NULL OR cb.solo_or_group = ?)
                ${scope.sql}
            )
            SELECT
              COALESCE(player_id, display_name, player_name, 'unknown') AS player_key,
              display_name,
              player_id,
              player_name,
              ship_name,
              ship_level,
              fleet_grade,
              encounter_family,
              effective_target_family AS target_family,
              solo_or_group,
              COUNT(*) AS sample_size,
              COUNT(DISTINCT comparison_key) AS comparison_group_count,
              AVG(encounter_score) AS avg_encounter_score,
              AVG(damage_exchange_ratio) AS avg_damage_exchange_ratio,
              AVG(damage_dealt_per_round) AS avg_damage_dealt_per_round,
              AVG(damage_taken_per_round) AS avg_damage_taken_per_round,
              AVG(damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
              AVG(damage_taken_per_attack) AS avg_damage_taken_per_attack,
              AVG(avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
              AVG(crit_rate_dealt) AS avg_crit_rate_dealt,
              AVG(hull_repair_per_round) AS avg_hull_repair_per_round,
              AVG(offense_rating) AS avg_offense_rating,
              AVG(defense_rating) AS avg_defense_rating,
              AVG(health_rating) AS avg_health_rating,
              AVG(officer_rating) AS avg_officer_rating,
              AVG(deflector_rating) AS avg_deflector_rating,
              AVG(forbidden_tech_rating) AS avg_forbidden_tech_rating
            FROM filtered
            GROUP BY
              player_key,
              display_name,
              player_id,
              player_name,
              ship_name,
              ship_level,
              fleet_grade,
              encounter_family,
              effective_target_family,
              solo_or_group
            ORDER BY sample_size DESC, avg_encounter_score DESC
            LIMIT ?
        `).all(
            player, likeText(player),
            ship, likeText(ship),
            encounterFamily, encounterFamily,
            targetFamily, likeText(targetFamily),
            soloOrGroup, soloOrGroup,
            ...scope.params,
            limit,
        );
    } finally {
        db.close();
    }
}

function getBattleEvidence(args: Record<string, unknown>, client?: McpApiClient) {
    const eventId = args.event_id === undefined || args.event_id === null ? null : Number(args.event_id);
    const player = nullableText(args.player);
    const ship = nullableText(args.ship);
    let encounterFamily = nullableText(args.encounter_family);
    let targetFamily = nullableText(args.target_family);
    const targetLevel = args.target_level === undefined || args.target_level === null ? null : Number(args.target_level);
    const soloOrGroup = nullableText(args.solo_or_group);
    const qualityBucket = nullableText(args.quality_bucket);
    const minQualityScore = args.min_quality_score === undefined || args.min_quality_score === null ? null : Number(args.min_quality_score);
    const comparisonKey = nullableText(args.comparison_key);
    const limit = clampLimit(Number(args.limit ?? 25), 25, 100);
    ({ encounterFamily, targetFamily } = normalizeEncounterFilters({ encounterFamily, targetFamily }));
    if (targetLevel !== null && !Number.isFinite(targetLevel)) {
        throw new Error("battle_evidence target_level must be numeric when provided.");
    }
    if (minQualityScore !== null && !Number.isFinite(minQualityScore)) {
        throw new Error("battle_evidence min_quality_score must be numeric when provided.");
    }
    const db = openParsedDb();
    try {
        if (eventId !== null && Number.isFinite(eventId)) scopeAnalyticsToEvents(db, [eventId]);
        const scope = mcpEventIdScope("bq.event_id", client);
        return db.prepare(`
            SELECT
              bq.event_id,
              bq.battle_id,
              bq.battle_time,
              bq.battle_type,
              bq.encounter_family,
              COALESCE(hm.hostile_family, bq.target_family, cb.target_family) AS target_family,
              hm.hostile_name AS resolved_hostile_name,
              hm.hostile_family AS resolved_hostile_family,
              hm.hostile_level AS resolved_hostile_level,
              hm.match_method AS hostile_match_method,
              hm.exact_hp_match AS exact_hp_match,
              bq.solo_or_group,
              bq.initiator_name,
              bq.target_name,
              bq.initiator_ship_name,
              bq.target_ship_name,
              cb.opponent_ship_level AS target_level,
              cb.ship_name AS player_ship_name,
              cb.display_name AS player_display_name,
              cb.player_name,
              cb.player_id,
              cb.comparison_key,
              bq.rounds,
              bq.attack_events,
              bq.ship_count,
              bq.actual_damage_taken,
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
              bq.damage_before_mitigation,
              bq.avg_overall_mitigation_pct,
              bq.crit_rate,
              bq.total_repair,
              bq.quality_bucket,
              bq.quality_score,
              bq.quality_warnings,
              CASE
                WHEN bq.quality_bucket = 'bad' THEN 'Do not use as evidence until parse/data issues are fixed.'
                WHEN bq.quality_bucket IN ('good', 'partial') THEN 'Usable battle-log evidence. Use player_damage_taken_actual for player survivability; actual_damage_taken is battle-wide damage to all defenders.'
                ELSE 'Noisy battle-log evidence; use only as a weak observation.'
              END AS evidence_note
            FROM stfc_battle_quality bq
            LEFT JOIN stfc_comparable_battles cb
              ON cb.event_id = bq.event_id
             AND cb.side = 'initiator'
            LEFT JOIN stfc_battle_hostile_matches hm
              ON hm.event_id = bq.event_id
            WHERE (? IS NULL OR bq.event_id = ?)
              AND (? IS NULL OR (
                    COALESCE(bq.initiator_name, cb.display_name, cb.player_name, cb.player_id, '') LIKE ?
                 OR replace(lower(COALESCE(bq.initiator_name, cb.display_name, cb.player_name, '')), '[swat] ', '') = ?
              ))
              AND (? IS NULL OR COALESCE(cb.ship_name, bq.initiator_ship_name, bq.target_ship_name, '') LIKE ?)
              AND (? IS NULL OR COALESCE(bq.encounter_family, cb.encounter_family, '') = ?)
              AND (? IS NULL OR COALESCE(hm.hostile_family, bq.target_family, cb.target_family, '') LIKE ?)
              AND (? IS NULL OR COALESCE(hm.hostile_level, cb.opponent_ship_level) = ?)
              AND (? IS NULL OR COALESCE(bq.solo_or_group, cb.solo_or_group, '') = ?)
              AND (? IS NULL OR bq.quality_bucket = ?)
              AND (? IS NULL OR bq.quality_score >= ?)
              AND (? IS NULL OR (
                COALESCE(bq.encounter_family, '') || '|' ||
                COALESCE(cb.ship_name, bq.initiator_ship_name, bq.target_ship_name, '') || '|' ||
                COALESCE(bq.target_family, '')
              ) = ?)
              ${scope.sql}
            ORDER BY bq.event_id DESC
            LIMIT ?
        `).all(
            eventId, eventId,
            player, likeText(player), player ? normalizePlayerDisplayName(player) : null,
            ship, likeText(ship),
            encounterFamily, encounterFamily,
            targetFamily, likeText(targetFamily),
            targetLevel, targetLevel,
            soloOrGroup, soloOrGroup,
            qualityBucket, qualityBucket,
            minQualityScore, minQualityScore,
            comparisonKey, comparisonKey,
            ...scope.params,
            limit,
        );
    } finally {
        db.close();
    }
}

function average(rows: any[], key: string) {
    const values = rows.map((row) => Number(row?.[key])).filter(Number.isFinite);
    if (!values.length) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function finalHullPct(row: any) {
    const final = Number(row?.player_final_hhp);
    const initial = Number(row?.player_initial_hhp);
    if (!Number.isFinite(final) || !Number.isFinite(initial) || initial <= 0) return null;
    return (final / initial) * 100;
}

function farmVerdict(direct: any[], nearby: any[], targetLevel: number | null) {
    const evidence = direct.length ? direct : nearby;
    if (!evidence.length) return { verdict: "no_evidence", confidence: "insufficient", reason: "No matching direct or nearby battle-log evidence found." };
    const wins = evidence.filter((row) => Number(row.analytics_initiator_wins ?? row.inferred_initiator_wins) === 1).length;
    const usable = evidence.filter((row) => ["good", "partial"].includes(String(row.quality_bucket ?? ""))).length;
    const avgFinalHull = average(evidence.map((row) => ({ pct: finalHullPct(row) })), "pct");
    const winRate = wins / evidence.length;

    if (direct.length >= 3 && winRate >= 0.8 && (avgFinalHull === null || avgFinalHull > 15)) {
        return { verdict: "proven", confidence: usable >= 3 ? "high" : "medium", reason: "Multiple direct matching wins are present." };
    }
    if (direct.length > 0 && winRate >= 0.6) {
        return { verdict: "likely", confidence: usable > 0 ? "medium" : "low", reason: "Direct evidence exists, but sample size or quality is limited." };
    }
    if (!direct.length && nearby.length >= 3 && winRate >= 0.75) {
        return { verdict: "likely", confidence: "medium", reason: `No direct level ${targetLevel ?? "target"} sample, but nearby levels look successful.` };
    }
    return { verdict: "risky", confidence: usable > 0 ? "low" : "insufficient", reason: "Evidence is sparse, mixed, or shows low survival/win reliability." };
}

function canFarmTarget(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    const ship = nullableText(args.ship);
    const targetFamily = nullableText(args.target_family);
    const targetLevel = args.target_level === undefined || args.target_level === null ? null : Number(args.target_level);
    const encounterFamily = nullableText(args.encounter_family) ?? "hostile";

    if (!player) throw new Error("can_farm_target requires player.");
    if (!ship) throw new Error("can_farm_target requires ship.");
    if (!targetFamily) throw new Error("can_farm_target requires target_family.");
    if (targetLevel !== null && !Number.isFinite(targetLevel)) throw new Error("can_farm_target target_level must be numeric.");

    const direct = getBattleEvidence({
        player,
        ship,
        target_family: targetFamily,
        target_level: targetLevel,
        encounter_family: encounterFamily,
        min_quality_score: args.min_quality_score ?? 50,
        limit: 50,
    }, client);

    const db = openParsedDb();
    let nearby: any[] = [];
    try {
        if (!direct.length && targetLevel !== null) {
            const scope = mcpEventIdScope("cb.event_id", client);
            nearby = db.prepare(`
                SELECT
                  cb.event_id,
                  cb.battle_id,
                  cb.battle_time,
                  cb.encounter_family,
                  cb.target_family,
                  cb.opponent_ship_level AS target_level,
                  cb.ship_name AS player_ship_name,
                  cb.display_name AS player_display_name,
                  cb.player_name,
                  cb.rounds,
                  cb.damage_taken_actual AS player_damage_taken_actual,
                  cb.net_hull_damage_after_repairs AS player_net_hull_damage_after_repairs,
                  cb.final_hhp AS player_final_hhp,
                  cb.initial_hhp AS player_initial_hhp,
                  cb.damage_exchange_ratio AS player_damage_exchange_ratio,
                  cb.quality_bucket,
                  cb.quality_score,
                  bq.analytics_initiator_wins,
                  bq.inferred_initiator_wins
                FROM stfc_comparable_battles cb
                LEFT JOIN stfc_battle_quality bq ON bq.event_id = cb.event_id
                WHERE cb.side = 'initiator'
                  AND COALESCE(cb.display_name, cb.player_name, cb.player_id, '') LIKE ?
                  AND cb.ship_name LIKE ?
                  AND cb.target_family LIKE ?
                  AND cb.encounter_family = ?
                  AND cb.opponent_ship_level BETWEEN ? AND ?
                  AND cb.quality_bucket IN ('good', 'partial')
                  ${scope.sql}
                ORDER BY ABS(cb.opponent_ship_level - ?) ASC, cb.event_id DESC
                LIMIT 50
            `).all(
                likeText(player),
                likeText(ship),
                likeText(targetFamily),
                encounterFamily,
                targetLevel - 1,
                targetLevel + 1,
                ...scope.params,
                targetLevel,
            ) as any[];
        }
    } finally {
        db.close();
    }

    const verdict = farmVerdict(direct, nearby, targetLevel);
    const evidence = direct.length ? direct : nearby;
    const nearestObservedLevel = evidence
        .map((row) => Number(row.target_level))
        .filter(Number.isFinite)
        .sort((a, b) => targetLevel === null ? b - a : Math.abs(a - targetLevel) - Math.abs(b - targetLevel))[0] ?? null;

    return {
        verdict: verdict.verdict,
        confidence: verdict.confidence,
        confidence_reason: verdict.reason,
        direct_sample_size: direct.length,
        nearby_sample_size: nearby.length,
        nearest_observed_level: nearestObservedLevel,
        avg_rounds: average(evidence, "rounds"),
        avg_player_damage_taken: average(evidence, "player_damage_taken_actual"),
        avg_net_hull_damage_after_repairs: average(evidence, "player_net_hull_damage_after_repairs"),
        avg_final_hull_pct: average(evidence.map((row) => ({ pct: finalHullPct(row) })), "pct"),
        evidence_ids: evidence.slice(0, 20).map((row) => row.event_id),
        missing: [
            !direct.length && targetLevel !== null ? `No direct level ${targetLevel} sample.` : null,
            !evidence.length ? "No direct or nearby usable evidence." : null,
        ].filter(Boolean),
        direct_evidence: direct.slice(0, 10),
        nearby_evidence: nearby.slice(0, 10),
    };
}

function analyzeStfcQuestionTool(args: Record<string, unknown>, client?: McpApiClient) {
    const question = String(args.question ?? "").trim();
    const player = nullableText(args.player) ?? nullableText(process.env.STFC_DEFAULT_PLAYER);
    if (!player) throw new Error("Specify a player name.");
    if (!question) throw new Error("analyze_stfc_question requires question.");

    const resolved = {
        ...resolveQuestionEntities(question),
        normalized_player: normalizePlayerDisplayName(player),
    };

    const directEvidence = getBattleEvidence({
        player,
        ship: resolved.ship,
        target_family: resolved.target_family,
        target_level: resolved.target_level,
        encounter_family: resolved.encounter_family,
        solo_or_group: resolved.solo_or_group,
        min_quality_score: 50,
        limit: 25,
    }, client);

    const farmability = resolved.intent === "can_farm" && resolved.ship && resolved.target_family
        ? canFarmTarget({
            player,
            ship: resolved.ship,
            target_family: resolved.target_family,
            target_level: resolved.target_level,
            encounter_family: resolved.encounter_family ?? "hostile",
        }, client)
        : null;

    const confidence = farmability?.confidence ?? (directEvidence.length >= 3 ? "high" : directEvidence.length ? "medium" : "insufficient");
    return {
        status: directEvidence.length || farmability?.nearby_sample_size ? "ok" : "insufficient_data",
        intent: resolved.intent,
        player,
        resolved_entities: resolved,
        direct_evidence: directEvidence,
        nearby_evidence: farmability?.nearby_evidence ?? [],
        baseline: resolved.ship ? getPlayerShipBaseline({
            player,
            ship: resolved.ship,
            target_family: resolved.target_family,
            encounter_family: resolved.encounter_family,
            solo_or_group: resolved.solo_or_group,
            limit: 5,
        }, client) : [],
        farmability,
        confidence,
        missing: [
            !resolved.ship ? "ship not resolved from question" : null,
            !resolved.target_family ? "target family not resolved from question" : null,
            !directEvidence.length ? "no direct matching battle evidence" : null,
        ].filter(Boolean),
        allowed_claims: [
            "Use only the returned direct_evidence, nearby_evidence, baseline, and farmability fields.",
            "Say when evidence is missing or only nearby rather than direct.",
            "Use player_damage_taken_actual and player_net_hull_damage_after_repairs for player survivability.",
        ],
        forbidden_claims: [
            "Do not claim the player can farm a target when verdict is no_evidence or confidence is insufficient.",
            "Do not treat battle-wide actual_damage_taken as player damage taken.",
            "Do not invent officer, ship, research, or building effects not present in returned evidence.",
        ],
        answer_instructions: [
            "Answer briefly for chat unless response_mode is full.",
            "Lead with verdict/confidence, then cite sample size and missing data.",
        ],
    };
}

function getPlayerSummary(args: Record<string, unknown>, client?: McpApiClient) {
    const player = nullableText(args.player);
    if (!player) {
        throw new Error("player_summary requires player.");
    }
    const days = Math.max(1, Math.min(Number(args.days ?? 7), 365));
    const limit = clampLimit(Number(args.limit ?? 5), 5, 25);
    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("bps.event_id", client);
        const params = [likeText(player), `-${days} days`, ...scope.params];
        const overall = db.prepare(`
            SELECT
              ? AS player,
              ? AS days,
              COUNT(DISTINCT bps.event_id) AS battles,
              COUNT(DISTINCT CASE WHEN bps.inferred_initiator_wins = 1 THEN bps.event_id END) AS wins,
              COUNT(DISTINCT CASE WHEN bps.inferred_initiator_wins = 0 THEN bps.event_id END) AS losses,
              SUM(COALESCE(bps.player_damage_dealt_actual, 0)) AS damage_dealt,
              SUM(COALESCE(bps.player_damage_taken_actual, 0)) AS damage_taken,
              AVG(bps.player_avg_overall_mitigation_pct) AS avg_mitigation_pct,
              AVG(CASE WHEN bps.player_attacks_dealt > 0 THEN CAST(bps.player_crits_dealt AS REAL) / bps.player_attacks_dealt END) AS avg_crit_rate,
              SUM(COALESCE(bps.player_hull_repaired, 0)) AS hull_repaired,
              MIN(bps.battle_time) AS first_battle_time,
              MAX(bps.battle_time) AS last_battle_time
            FROM stfc_battle_player_summary bps
            WHERE COALESCE(bps.player_name, bps.player_display_name, bps.player_id, '') LIKE ?
              AND datetime(bps.battle_time) >= datetime('now', ?)
              ${scope.sql}
        `).get(player, days, ...params);
        const topShips = db.prepare(`
            SELECT
              bps.player_ship_name AS ship_name,
              bps.player_ship_level AS ship_level,
              COUNT(DISTINCT bps.event_id) AS samples,
              SUM(COALESCE(bps.player_damage_dealt_actual, 0)) AS damage_dealt,
              SUM(COALESCE(bps.player_damage_taken_actual, 0)) AS damage_taken,
              AVG(bps.player_damage_exchange_ratio) AS avg_damage_exchange_ratio,
              AVG(bps.player_avg_overall_mitigation_pct) AS avg_mitigation_pct
            FROM stfc_battle_player_summary bps
            WHERE COALESCE(bps.player_name, bps.player_display_name, bps.player_id, '') LIKE ?
              AND datetime(bps.battle_time) >= datetime('now', ?)
              ${scope.sql}
            GROUP BY bps.player_ship_name, bps.player_ship_level
            ORDER BY samples DESC, damage_dealt DESC
            LIMIT ?
        `).all(...params, limit);
        const latest = db.prepare(`
            SELECT event_id, battle_time, player_ship_name, player_ship_level,
                   inferred_initiator_wins, player_damage_dealt_actual, player_damage_taken_actual,
                   player_avg_overall_mitigation_pct, player_damage_exchange_ratio
            FROM stfc_battle_player_summary bps
            WHERE COALESCE(bps.player_name, bps.player_display_name, bps.player_id, '') LIKE ?
              ${scope.sql}
            ORDER BY bps.event_id DESC
            LIMIT ?
        `).all(likeText(player), ...scope.params, limit);
        const hostileKills = getHostileKillCount({ player, days }, client);
        return { overall: { ...(overall as any), hostile_kills: (hostileKills as any)?.hostile_kills ?? null }, top_ships: topShips, latest_battles: latest };
    } finally {
        db.close();
    }
}

function getLeaderboard(args: Record<string, unknown>, client?: McpApiClient) {
    const metric = nullableText(args.metric) ?? "damage_dealt";
    const days = Math.max(1, Math.min(Number(args.days ?? 7), 365));
    const battleType = nullableText(args.battle_type);
    const limit = clampLimit(Number(args.limit ?? 10), 10, 50);
    const metrics: Record<string, { expression: string; label: string; order: string }> = {
        damage_dealt: { expression: "SUM(COALESCE(bq.player_damage_dealt_actual, 0))", label: "damage_dealt", order: "DESC" },
        damage_taken: { expression: "SUM(COALESCE(bq.player_damage_taken_actual, 0))", label: "damage_taken", order: "ASC" },
        mitigation: { expression: "AVG(bq.player_avg_overall_mitigation_pct)", label: "avg_mitigation_pct", order: "DESC" },
        hostile_kills: { expression: "COUNT(DISTINCT CASE WHEN bq.battle_type = 'hostile' AND bq.analytics_initiator_wins = 1 THEN bq.event_id END)", label: "hostile_kills", order: "DESC" },
        repairs: { expression: "SUM(COALESCE(bq.player_hull_repaired, 0))", label: "hull_repaired", order: "DESC" },
        crit_rate: { expression: "AVG(bq.player_crit_rate_dealt)", label: "avg_crit_rate", order: "DESC" },
    };
    const selected = metrics[metric];
    if (!selected) {
        throw new Error(`leaderboard metric must be one of: ${Object.keys(metrics).join(", ")}.`);
    }
    const db = openParsedDb();
    try {
        const scope = mcpEventIdScope("bq.event_id", client);
        return db.prepare(`
            SELECT
              COALESCE(bq.initiator_name, 'unknown') AS player,
              ${selected.expression} AS value,
              COUNT(DISTINCT bq.event_id) AS battles,
              COUNT(DISTINCT CASE WHEN bq.analytics_initiator_wins = 1 THEN bq.event_id END) AS wins,
              AVG(bq.quality_score) AS avg_quality_score,
              MIN(bq.battle_time) AS first_battle_time,
              MAX(bq.battle_time) AS last_battle_time
            FROM stfc_battle_quality bq
            WHERE datetime(bq.battle_time) >= datetime('now', ?)
              AND (? IS NULL OR bq.battle_type = ?)
              AND COALESCE(bq.initiator_name, '') <> ''
              ${scope.sql}
            GROUP BY player
            HAVING battles > 0
            ORDER BY value ${selected.order}, battles DESC
            LIMIT ?
        `).all(`-${days} days`, battleType, battleType, ...scope.params, limit)
            .map((row: any, index: number) => ({ rank: index + 1, metric, metric_label: selected.label, days, battle_type: battleType, ...row }));
    } finally {
        db.close();
    }
}

function getChatQuickAnswer(args: Record<string, unknown>, client?: McpApiClient) {
    const commandType = (nullableText(args.command_type) ?? "summary").toLowerCase();
    const player = nullableText(args.player);
    const days = Math.max(1, Math.min(Number(args.days ?? 7), 365));
    if (commandType === "leaderboard" || commandType === "top_damage") {
        const [top] = getLeaderboard({ metric: commandType === "top_damage" ? "damage_dealt" : args.metric, days, limit: 1, battle_type: args.battle_type }, client) as any[];
        return oneLine(top
            ? `Top ${top.metric_label} (${days}d): ${top.player} with ${compactNumber(top.value)} over ${top.battles} battles.`
            : `No leaderboard data found for the last ${days}d.`);
    }
    if (!player) {
        throw new Error("chat_quick_answer requires player unless command_type is leaderboard/top_damage.");
    }
    if (commandType === "hostiles") {
        const row = getHostileKillCount({ player, days }, client) as any;
        return oneLine(`${player}: ${row.hostile_kills ?? 0} hostile kills, ${row.distinct_hostile_losses ?? 0} hostile losses in ${days}d.`);
    }
    if (commandType === "rep") {
        const rep = getHostileRepSummary({ player, days }, client) as any;
        const top = rep.by_reputation?.[0];
        return oneLine(top
            ? `${player}: net ${compactNumber(rep.totals?.net_reputation)} rep in ${days}d. Top: ${top.reputation} ${compactNumber(top.net_reputation)} net.`
            : `${player}: no rep rows found in ${days}d.`);
    }
    const battles = getBattlesForPlayer(player, 25);
    if (!battles.length) {
        return oneLine(`${player}: no parsed battles found yet.`);
    }
    const wins = battles.filter((battle) => Number(battle.analytics_initiator_wins ?? battle.initiator_wins ?? 0) === 1).length;
    const latest = battles[0];
    return oneLine(`${player}: latest ${battles.length} logged battles show ${wins} wins. Latest: event ${latest.event_id ?? latest.id}, ${describeBattleLine(latest)}.`);
}

function getMechanicsCatalog() {
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT *
            FROM stfc_mechanics_catalog
            ORDER BY object_name
        `).all();
    } finally {
        db.close();
    }
}

function getExpectationProfile(encounterType: string, appliesTo?: string) {
    const db = openParsedDb();
    try {
        const params = {
            encounterType,
            appliesTo: appliesTo ?? null,
        };
        const profiles = db.prepare(`
            SELECT *
            FROM stfc_expectation_profile_details
            WHERE encounter_type = @encounterType
              AND (@appliesTo IS NULL OR applies_to = @appliesTo OR applies_to IS NULL)
            ORDER BY
              CASE WHEN applies_to = @appliesTo THEN 0 ELSE 1 END,
              confidence DESC
        `).all(params);
        const rules = db.prepare(`
            SELECT r.*, s.title AS source_title, s.url AS source_url, s.source_type
            FROM stfc_encounter_rules r
            LEFT JOIN stfc_mechanics_sources s ON s.source_id = r.source_id
            WHERE r.encounter_type = @encounterType
              AND (@appliesTo IS NULL OR r.applies_to = @appliesTo OR r.applies_to IS NULL)
            ORDER BY r.priority, r.rule_id
        `).all(params);
        const crews = db.prepare(`
            SELECT c.*, s.title AS source_title, s.url AS source_url, s.source_type
            FROM stfc_recommended_crews c
            LEFT JOIN stfc_mechanics_sources s ON s.source_id = c.source_id
            WHERE c.encounter_type = @encounterType
              AND (@appliesTo IS NULL OR c.applies_to = @appliesTo OR c.applies_to IS NULL)
            ORDER BY c.crew_id
        `).all(params);

        return { profiles, rules, recommended_crews: crews };
    } finally {
        db.close();
    }
}

function getStatSources(statName: string) {
    const db = openParsedDb();
    try {
        return db.prepare(`
            SELECT ss.*, s.title AS source_title, s.url AS source_url, s.source_type
            FROM stfc_stat_sources ss
            LEFT JOIN stfc_mechanics_sources s ON s.source_id = ss.source_id
            WHERE lower(ss.stat_name) = lower(?)
            ORDER BY ss.scope, ss.source_name
        `).all(statName);
    } finally {
        db.close();
    }
}

function normalizeSearch(value: unknown) {
    return String(value ?? "").trim().toLowerCase();
}

function clampLimit(limit: number, fallback = 5, max = 25) {
    return Math.max(1, Math.min(Number.isFinite(limit) ? limit : fallback, max));
}

function getNameMap(row: ParsedBattleRow) {
    for (const jsonText of [row.event_raw_json, row.raw_json]) {
        if (!jsonText) continue;

        try {
            const raw = JSON.parse(jsonText);
            const names = raw?.names;
            if (names && typeof names === "object") {
                return names as Record<string, { name?: string; alliance_name?: string }>;
            }
        } catch {
            // Keep looking in the next raw source.
        }
    }

    return {};
}

function resolveParticipantName(row: ParsedBattleRow, id: string | null | undefined) {
    if (!id) return null;

    const name = getNameMap(row)?.[id]?.name;
    return name ? `${name} (${id})` : id;
}

function resolvedPlayerName(row: ParsedBattleRow, id: string | null | undefined) {
    if (!id) return null;
    return getNameMap(row)?.[id]?.name ?? id;
}

function getBattleParticipants(row: ParsedBattleRow) {
    const participants = new Set<string>();
    const names = getNameMap(row);

    for (const value of [row.attacker, row.defender, row.initiator_id, row.target_id]) {
        if (value) participants.add(String(value));
        const name = names[String(value)]?.name;
        if (name) participants.add(name);
    }

    for (const [id, entry] of Object.entries(names)) {
        participants.add(id);
        if (entry?.name) participants.add(entry.name);
        if (entry?.alliance_name) participants.add(entry.alliance_name);
    }

    try {
        const parsed = JSON.parse(row.parsed_json || "{}");
        const ships = Array.isArray(parsed?.allShips) ? parsed.allShips : [];
        for (const ship of ships) {
            for (const value of [ship?.displayName, ship?.playerId, ship?.fleetInfo?.uid]) {
                if (value) participants.add(String(value));
            }
        }
    } catch {
        // Ignore malformed parsed JSON here; enrich_battle will surface parse issues.
    }

    return [...participants];
}

function battleMatchesPlayer(row: ParsedBattleRow, player: string) {
    const needle = normalizeSearch(player);
    if (!needle) return false;

    return getBattleParticipants(row).some((participant) =>
        normalizeSearch(participant).includes(needle));
}

function getBattlesForPlayer(player: string, limit: number): ParsedBattleRow[] {
    const db = openParsedDb();
    try {
        const cappedLimit = clampLimit(limit);
        const eventSql = getEventSql(db);
        const rows = db.prepare(`
            SELECT
                pb.*,
                ${eventSql.select}
            FROM stfc_parsed_battles pb
            LEFT JOIN stfc_events e ON e.id = pb.event_id
            ORDER BY pb.event_id DESC, pb.id DESC
            LIMIT @scanLimit
        `).all({ scanLimit: Math.max(100, cappedLimit * 100) }) as ParsedBattleRow[];

        const matches = rows.filter((row) => battleMatchesPlayer(row, player)).slice(0, cappedLimit);
        if (!matches.length) return [];

        const eventIds = matches.flatMap((row) => row.event_id === null ? [] : [row.event_id]);
        scopeAnalyticsToEvents(db, eventIds);
        const outcomes = db.prepare(`SELECT event_id, analytics_initiator_wins FROM stfc_battle_quality`)
            .all() as Array<{ event_id: number; analytics_initiator_wins: number | null }>;
        const outcomeByEvent = new Map(outcomes.map((row) => [row.event_id, row.analytics_initiator_wins]));
        return matches.map((row) => ({
            ...row,
            analytics_initiator_wins: row.event_id === null ? null : outcomeByEvent.get(row.event_id) ?? null,
        }));
    } finally {
        db.close();
    }
}

function describeBattleLine(row: ParsedBattleRow) {
    const eventId = row.event_id ?? row.id;
    const time = row.battle_time ?? row.event_time ?? "unknown time";
    const attacker = resolvedPlayerName(row, row.attacker ?? row.initiator_id) ?? "unknown";
    const defender = resolvedPlayerName(row, row.defender ?? row.target_id) ?? "unknown";
    const initiatorWins = row.analytics_initiator_wins ?? row.initiator_wins;
    const winner = initiatorWins ? attacker : defender;

    return `battle #${eventId}: ${time} | ${attacker} vs ${defender} | winner ${winner}`;
}

function fmt(value: unknown) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "0";
    if (Math.abs(num) >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
    if (Math.abs(num) >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (Math.abs(num) >= 1_000) return `${(num / 1_000).toFixed(2)}K`;
    return String(Math.round(num));
}

function pct(value: unknown) {
    const num = Number(value);
    return Number.isFinite(num) ? `${(num * 100).toFixed(1)}%` : "n/a";
}

function sumMetric(items: any[], key: string) {
    return items.reduce((total, item) => total + (Number(item?.[key]) || 0), 0);
}

function summarizeBattle(row: ParsedBattleRow) {
    const parsed = JSON.parse(row.parsed_json || "{}");
    const stats = parsed?.stats ?? {};
    const ships = Array.isArray(parsed?.allShips) ? parsed.allShips : [];
    const battleLog = Array.isArray(parsed?.battleLog) ? parsed.battleLog : [];
    const subRoundCount = battleLog.reduce((total: number, round: any) =>
        total + (Array.isArray(round?.subRounds) ? round.subRounds.length : 0), 0);
    const eventCount = battleLog.reduce((total: number, round: any) =>
        total + (Array.isArray(round?.subRounds)
            ? round.subRounds.reduce((inner: number, subRound: any) =>
                inner + (Array.isArray(subRound?.events) ? subRound.events.length : 0), 0)
            : 0), 0);
    const shipStats = stats?.ships ?? {};
    const shipLines = ships.map((ship: any) => {
        const id = String(ship?.shipId ?? ship?.infoId ?? "");
        const stat = shipStats[id] ?? {};
        const out = Array.isArray(stat.damageOut) ? stat.damageOut : [];
        const incoming = Array.isArray(stat.damageIn) ? stat.damageIn : [];
        const hp = Array.isArray(stat.hitPoints) ? stat.hitPoints.at(-1) : null;
        const critsOut = out.filter((entry: any) => entry?.crit).length;
        const levelMap = ship?.fleetInfo?.ship_levels ?? {};
        const level = levelMap[String(ship?.infoId)] ?? levelMap[id] ?? "?";
        const rawSide = String(ship?.side ?? "?");
        const side = rawSide === "initiator"
            ? "initiator"
            : rawSide === "target"
                ? "defender"
                : rawSide;
        const label = ship?.displayName ?? id;

        return [
            `${label} (${side}, lvl ${level})`,
            `  dealt ${fmt(sumMetric(out, "std_mitigated"))} std + ${fmt(sumMetric(out, "iso_mitigated"))} iso`,
            `  took ${fmt(sumMetric(incoming, "std_mitigated"))} std + ${fmt(sumMetric(incoming, "iso_mitigated"))} iso`,
            `  crits out ${critsOut}; final SHP ${fmt(hp?.shp)} / HHP ${fmt(hp?.hhp)}`,
        ].join("\n");
    });

    const attackPreview = (row.summary_text ?? "")
        .split(/\r?\n/)
        .filter((line) => /\tATTACK\t/.test(line))
        .slice(0, 6)
        .map((line) => {
            const cols = line.split("\t");
            return `${cols[0]}.${cols[1]}.${cols[2]} ${cols[3]} -> ${cols[5]} weapon ${cols[6]} std ${cols[9] || cols[8] || "0"} iso ${cols[11] || cols[10] || "0"} crit ${cols[15] || "?"}`;
        });

    const allDamage = Object.values(shipStats).flatMap((stat: any) =>
        Array.isArray(stat?.damageOut) ? stat.damageOut : []);
    const avgStdMitigation = allDamage.length
        ? allDamage.reduce((total: number, item: any) => total + (Number(item?.std_mitigation) || 0), 0) / allDamage.length
        : null;
    const avgIsoMitigation = allDamage.length
        ? allDamage.reduce((total: number, item: any) => total + (Number(item?.iso_mitigation) || 0), 0) / allDamage.length
        : null;

    const eventId = row.event_id ?? row.id;
    const attacker = resolvedPlayerName(row, row.attacker ?? row.initiator_id) ?? "unknown";
    const defender = resolvedPlayerName(row, row.defender ?? row.target_id) ?? "unknown";
    const winner = (row.analytics_initiator_wins ?? row.initiator_wins)
        ? attacker
        : defender;
    const lines = [
        `Battle event ${row.event_id ?? row.id}`,
        `Time: ${row.battle_time ?? row.event_time ?? ships[0]?.fleetInfo?.battle_start_time ?? "unknown"}`,
        `Participants: ${attacker} vs ${defender}`,
        `Winner: ${winner}`,
        `Rounds: ${battleLog.length}`,
        `Subrounds: ${subRoundCount}`,
        `Events: ${eventCount}`,
        `Ships: ${ships.length}`,
        `Average mitigation: std ${pct(avgStdMitigation)} / iso ${pct(avgIsoMitigation)}`,
        "",
        ...shipLines,
        "",
        `More detail: /battle-officers battle_number:${eventId}, /battle-repairs battle_number:${eventId}, /battle-ships battle_number:${eventId}`,
    ];

    if (attackPreview.length) {
        lines.push("", "Attack preview:", ...attackPreview);
    }

    return lines.filter(Boolean).join("\n");
}

async function handleMcpJsonRpcPost(req: Request, res: Response) {
    const id = req.body?.id ?? null;
    const method = req.body?.method;

    try {
        if (method === "initialize") {
            return res.json(mcpResult(id, {
                protocolVersion: req.body?.params?.protocolVersion ?? "2025-06-18",
                capabilities: {
                    tools: {
                        listChanged: false,
                    },
                },
                serverInfo: {
                    name: "stfc-tool",
                    version: "1.0.0",
                },
            }));
        }

        if (method === "notifications/initialized") {
            return id === null || id === undefined
                ? res.status(204).end()
                : res.json(mcpResult(id, {}));
        }

        if (method === "ping") {
            return res.json(mcpResult(id, {}));
        }

        if (method === "resources/list" || method === "prompts/list") {
            const key = method === "resources/list" ? "resources" : "prompts";
            return res.json(mcpResult(id, { [key]: [] }));
        }

        if (method === "tools/list") {
            return res.json(mcpResult(id, {
                tools: withOutputSchema([
                    ...crewTools,
                    {
                        name: "enrich_battle",
                        description: "Summarize a parsed STFC battle by event id, row id, or battle id.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                id: { type: "integer" },
                                pk_id: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "recent_battles",
                        description: "List recent parsed STFC battle rows, optionally filtered by an exact mar_ hostile ID.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                opponent: { type: "string", description: "Exact hostile ID, e.g. mar_f8c6b47e_72" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "player_battles",
                        description: "List recent parsed STFC battles for a player name or player id.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                limit: { type: "integer" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "player_latest_battle",
                        description: "Summarize the latest parsed STFC battle for a player name or player id.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "hull_repair_summary",
                        description: "Read the stfc_battle_repair_summary view. Returns total hull repair and average repair per round, optionally for one event_id.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "hull_repair_events",
                        description: "Read individual hull repair events from the stfc_hull_repair view for a battle event_id.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                limit: { type: "integer" },
                            },
                            required: ["event_id"],
                        },
                    },
                    {
                        name: "stfc_data_catalog",
                        description: "Explain the MCP-friendly STFC database views and when to use each one.",
                        inputSchema: {
                            type: "object",
                            properties: {},
                        },
                    },
                    {
                        name: "database_archives",
                        description: "List timestamped STFC SQLite backup databases available for deliberate older-data lookup.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "archive_query",
                        description: "Run a read-only, capped SELECT/WITH query against one STFC backup database. Use only when live data has been pruned or the user asks for older archived data.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                backup_path: { type: "string", description: "Optional path returned by database_archives. Defaults to newest archive." },
                                sql: { type: "string" },
                                limit: { type: "integer" },
                            },
                            required: ["sql"],
                        },
                    },
                    {
                        name: "run_query",
                        description: "Owner-only emergency SQL escape hatch. Runs a read-only capped query against the live STFC DB with a hard worker timeout.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                sql: { type: "string" },
                                limit: { type: "integer" },
                                timeout_ms: { type: "integer" },
                            },
                            required: ["sql"],
                        },
                    },
                    {
                        name: "game_entity_search",
                        description: "Search queryable STFC game-data entities from entities/all.json/stfc.space with alias and typo-tolerant matching.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                query: { type: "string" },
                                entity_type: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "officer_ability_catalog",
                        description: "Lookup static STFC officer captain, bridge, and below-decks abilities from all.json, including ability text and rank value data.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                officer: { type: "string" },
                                ability: { type: "string" },
                                role: { type: "string", description: "captain, bridge, below_decks, captain_ability, ability, or below_decks_ability" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "officer_capability_rules",
                        description: "Look up explicit officer caveats: nerfed/limited/blocked abilities, level caps, hostile exclusions, and crew combo conflicts.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                officer: { type: "string" },
                                role: { type: "string", description: "captain, bridge, or below_decks" },
                                status: { type: "string", description: "works, limited, nerfed, blocked, unknown" },
                                capability_type: { type: "string", description: "level_cap, hostile_exclusion, combo_conflict, encounter_limit, nerf, passive_not_logged, or other" },
                                encounter_family: { type: "string" },
                                target_family: { type: "string" },
                                target_level: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "alias_lookup",
                        description: "Resolve shorthand, raw target families, nicknames, and common user wording to canonical STFC entities or mechanics terms.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                query: { type: "string" },
                                canonical_type: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "hostile_profile",
                        description: "Return hostile game-data profile, resolved battle-to-hostile matches, components/weapons, and hostile abilities/buffs by event id, name/family/level.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                hostile: { type: "string" },
                                target_family: { type: "string" },
                                level: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "battle_facts",
                        description: "Return the compact MCP fact packet for one battle: battle summary, ship summaries, hull repairs, and officer triggers.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                            },
                            required: ["event_id"],
                        },
                    },
                    {
                        name: "ship_battle_summary",
                        description: "Read stfc_ship_battle_summary for one event_id. Use for per-ship damage, mitigation, repair, crit, and HP analysis.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                            },
                            required: ["event_id"],
                        },
                    },
                    {
                        name: "attack_mitigation",
                        description: "Read stfc_attack_mitigation for one event_id. Use for attack-level standard, isolytic, apex, shield, hull, and mitigation percentages.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                limit: { type: "integer" },
                            },
                            required: ["event_id"],
                        },
                    },
                    {
                        name: "officer_trigger_summary",
                        description: "Read stfc_officer_trigger_summary for one event_id. Use to see which officers fired, how often, and in which rounds.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                            },
                            required: ["event_id"],
                        },
                    },
                    {
                        name: "observed_crew_performance",
                        description: "Exact mar_ opponent IDs use the latest 200 matching events. Compare observed crew performance across comparable battles. Filters by ship, opponent, captain, bridge officer text, battle type, and minimum sample size.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                ship: { type: "string" },
                                opponent: { type: "string" },
                                captain: { type: "string" },
                                bridge_contains: { type: "string" },
                                battle_type: { type: "string" },
                                encounter_family: { type: "string" },
                                target_family: { type: "string" },
                                solo_or_group: { type: "string" },
                                min_sample: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "officer_observed_impact",
                        description: "Compare observed impact for an officer across comparable battles, grouped by ship/opponent/role with damage, mitigation, repair, crit, and trigger averages.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                officer: { type: "string" },
                                ship: { type: "string" },
                                opponent: { type: "string" },
                                role: { type: "string" },
                                battle_type: { type: "string" },
                                encounter_family: { type: "string" },
                                target_family: { type: "string" },
                                solo_or_group: { type: "string" },
                                min_sample: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "crew_change_comparison",
                        description: "Run a controlled observed crew test for one player. Returns same ship/target cohorts where exactly one captain, bridge, or below-deck slot changed, with sample sizes and performance deltas.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                ship: { type: "string" },
                                target_family: { type: "string" },
                                encounter_family: { type: "string" },
                                changed_role: { type: "string", description: "bridge, below_deck, captain, bridge_left, bridge_right, or below_deck_1 through below_deck_7" },
                                officer: { type: "string", description: "Only return comparisons where either changed officer matches this name." },
                                days: { type: "integer", description: "Rolling lookback window. Defaults to 90 days." },
                                min_sample: { type: "integer", description: "Minimum battles required for both loadouts. Defaults to 2." },
                                limit: { type: "integer" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "officer_recommendation_context",
                        description: "Return one MCP packet for officer recommendations: static officer ability text, whether current battle officers fired, observed officer impact, and top comparable crews.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                player: { type: "string" },
                                ship: { type: "string" },
                                opponent: { type: "string" },
                                officer: { type: "string" },
                                encounter_family: { type: "string" },
                                target_family: { type: "string" },
                                solo_or_group: { type: "string" },
                                min_sample: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "build_differences",
                        description: "Explain why a ship differs from comparable ships by returning ratings and performance deltas versus the comparison cohort.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                player: { type: "string" },
                                ship: { type: "string" },
                                opponent: { type: "string" },
                                comparison_key: { type: "string" },
                                min_sample: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "encounter_score_summary",
                        description: "Rank observed setups with encounter-aware scoring. Use this instead of one-size-fits-all damage ranking for hostiles, armadas, PvP, and outposts.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                encounter_family: { type: "string" },
                                ship: { type: "string" },
                                target_family: { type: "string" },
                                opponent: { type: "string" },
                                captain: { type: "string" },
                                bridge_contains: { type: "string" },
                                solo_or_group: { type: "string" },
                                min_sample: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "battle_quality",
                        description: "Return battle quality scores and warnings. Use before trusting a battle as evidence.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                quality_bucket: { type: "string" },
                                min_quality_score: { type: "number" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "hostile_kill_count",
                        description: "Count distinct hostile kills for a player over a rolling day window using corrected analytics_initiator_wins.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                days: { type: "integer" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "player_summary",
                        description: "Return a one-call snapshot for a player: battle totals, hostile kills, damage, mitigation, top ships, encounter mix, and latest battles.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                days: { type: "integer" },
                                limit: { type: "integer" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "leaderboard",
                        description: "Rank alliance players over a rolling window by damage_dealt, damage_taken, mitigation, hostile_kills, repairs, or crit_rate.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                metric: { type: "string" },
                                days: { type: "integer" },
                                battle_type: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "chat_quick_answer",
                        description: "Return a sub-450-character answer for in-game/alliance chat. command_type: summary, hostiles, rep, leaderboard, top_damage.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                command_type: { type: "string" },
                                metric: { type: "string" },
                                days: { type: "integer" },
                                battle_type: { type: "string" },
                            },
                        },
                    },
                    {
                        name: "hostile_rep_summary",
                        description: "Summarize hostile reputation gains, losses, and net changes by faction/resource for a player over a rolling day window.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                days: { type: "integer" },
                                faction: { type: "string" },
                                target: { type: "string" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "comparison_groups",
                        description: "Return normalized comparison cohorts with sample size, usable evidence, and average observed performance.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                comparison_key: { type: "string" },
                                encounter_family: { type: "string" },
                                ship: { type: "string" },
                                target_family: { type: "string" },
                                solo_or_group: { type: "string" },
                                min_usable_samples: { type: "integer" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "group_armadas",
                        description: "Return materialized group/solo-armada battle summaries with team totals and participant counts.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                player: { type: "string" },
                                target: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "group_armada_participants",
                        description: "Return one row per player-side ship participant in group/solo-armada style battles with crew, damage share, and team totals.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                player: { type: "string" },
                                target: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "player_ship_baseline",
                        description: "Summarize a player's observed ship baseline by encounter and target family. Requires player or ship.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                ship: { type: "string" },
                                encounter_family: { type: "string" },
                                target_family: { type: "string" },
                                solo_or_group: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "battle_evidence",
                        description: "Return recent or filtered evidence-ready battle rows with quality, encounter context, and core performance metrics.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                event_id: { type: "integer" },
                                player: { type: "string" },
                                ship: { type: "string" },
                                target_family: { type: "string" },
                                target_level: { type: "integer" },
                                encounter_family: { type: "string" },
                                solo_or_group: { type: "string" },
                                quality_bucket: { type: "string" },
                                min_quality_score: { type: "number" },
                                comparison_key: { type: "string" },
                                limit: { type: "integer" },
                            },
                        },
                    },
                    {
                        name: "normalize_player",
                        description: "Normalize a player display name for grouping, removing alliance tags like [SWAT].",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                            },
                            required: ["player"],
                        },
                    },
                    {
                        name: "resolve_question_entities",
                        description: "Extract likely STFC entities from a messy chat question, including ship, target family, raw mar_## markers, target level, and encounter family.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                question: { type: "string" },
                            },
                            required: ["question"],
                        },
                    },
                    {
                        name: "can_farm_target",
                        description: "Deterministically evaluate whether observed battle evidence supports farming a target with a ship.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                ship: { type: "string" },
                                target_family: { type: "string" },
                                target_level: { type: "integer" },
                                encounter_family: { type: "string" },
                                min_quality_score: { type: "number" },
                            },
                            required: ["player", "ship", "target_family"],
                        },
                    },
                    {
                        name: "analyze_stfc_question",
                        description: "Top-level deterministic evidence router. Resolves a user question, queries direct/nearby evidence, assigns confidence, and returns allowed/forbidden claims for the AI to narrate.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                player: { type: "string" },
                                question: { type: "string" },
                                response_mode: { type: "string" },
                            },
                            required: ["question"],
                        },
                    },
                    {
                        name: "mechanics_catalog",
                        description: "Explain the MCP-friendly STFC mechanics knowledge tables and when to use them.",
                        inputSchema: {
                            type: "object",
                            properties: {},
                        },
                    },
                    {
                        name: "expectation_profile",
                        description: "Return source-backed expectations, rules, and crews for an encounter type such as pve, armada, mining, pvp, or wave_defense. Use before judging a battle.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                encounter_type: { type: "string" },
                                applies_to: { type: "string" },
                            },
                            required: ["encounter_type"],
                        },
                    },
                    {
                        name: "stat_sources",
                        description: "Return known sources and scope rules for a stat, such as critical_mitigation.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                stat_name: { type: "string" },
                            },
                            required: ["stat_name"],
                        },
                    },
                ]),
            }));
        }

        if (method !== "tools/call") {
            return res.json(mcpError(id, -32601, `Unknown method: ${method}`));
        }

        const tool = req.body?.params?.name;
        const args = req.body?.params?.arguments ?? {};
        const client = res.locals.apiClient as McpApiClient | undefined;

        if (WRITE_CAPABLE_MCP_TOOLS.has(String(tool)) && !client?.can_write_mcp) {
            return res.json(mcpError(id, -32003, "This STFC API token is read-only for MCP database writes."));
        }

        if (crewTools.some(entry => entry.name === tool)) {
            const result = await callCrewTool(tool, args, STFC_API_BASE, mcpRequestToken(req), client);
            return res.json(mcpResult(id, mcpText(JSON.stringify(result))));
        }

        if (tool === "recent_battles") {
            const limit = Number(args.limit ?? 5);
            const battles = await getRecentParsedBattles(clampLimit(limit),client,args.opponent);
            const text = battles.length
                ? battles.map(describeBattleLine).join("\n")
                : `No matching parsed battles found.`;

            return res.json(mcpResult(id, mcpText(text)));
        }

        if (tool === "player_battles") {
            const player = String(args.player ?? "").trim();
            if (!player) {
                return res.json(mcpError(id, -32602, "player_battles requires player."));
            }

            const battles = getBattlesForPlayer(player, Number(args.limit ?? 5));
            const text = battles.length
                ? [
                    `Last ${battles.length} battle(s) matching "${player}":`,
                    ...battles.map(describeBattleLine),
                    "",
                    "Use /player-battle with the same player to summarize the latest one, or /battle with an event number above.",
                ].join("\n")
                : `No parsed battles found for "${player}" in ${PARSED_DB_PATH}. Import or parse combat logs first, then try again.`;

            return res.json(mcpResult(id, mcpText(text)));
        }

        if (tool === "player_latest_battle") {
            const player = String(args.player ?? "").trim();
            if (!player) {
                return res.json(mcpError(id, -32602, "player_latest_battle requires player."));
            }

            const [battle] = getBattlesForPlayer(player, 1);
            if (!battle) {
                return res.json(mcpError(id, 404, `No parsed battles found for "${player}".`));
            }

            return res.json(mcpResult(id, mcpText(summarizeBattle(battle))));
        }

        if (tool === "hull_repair_summary") {
            const eventId = args.event_id === undefined || args.event_id === null
                ? null
                : Number(args.event_id);
            if (eventId !== null && !Number.isFinite(eventId)) {
                return res.json(mcpError(id, -32602, "hull_repair_summary event_id must be an integer when provided."));
            }

            const rows = getHullRepairSummary(eventId, Number(args.limit ?? 10));
            return res.json(mcpResult(id, mcpText(JSON.stringify(rows, null, 2))));
        }

        if (tool === "hull_repair_events") {
            const eventId = Number(args.event_id);
            if (!Number.isFinite(eventId)) {
                return res.json(mcpError(id, -32602, "hull_repair_events requires event_id."));
            }

            const rows = getHullRepairEvents(eventId, Number(args.limit ?? 100));
            return res.json(mcpResult(id, mcpText(JSON.stringify(rows, null, 2))));
        }

        if (tool === "stfc_data_catalog") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getMcpDataCatalog(), null, 2))));
        }

        if (tool === "database_archives") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(listDatabaseArchives(args), null, 2))));
        }

        if (tool === "archive_query") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(queryDatabaseArchive(args), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "archive_query failed."));
            }
        }

        if (tool === "run_query") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(await runLiveQuery(args), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "run_query failed."));
            }
        }

        if (tool === "game_entity_search") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(searchGameEntities(args), null, 2))));
        }

        if (tool === "officer_ability_catalog") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getOfficerAbilityCatalog(args), null, 2))));
        }

        if (tool === "officer_capability_rules") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(getOfficerCapabilityRules(args), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "officer_capability_rules failed."));
            }
        }

        if (tool === "alias_lookup") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(lookupAliases(args), null, 2))));
        }

        if (tool === "hostile_profile") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getHostileProfile(args), null, 2))));
        }

        if (tool === "battle_facts") {
            const eventId = Number(args.event_id);
            if (!Number.isFinite(eventId)) {
                return res.json(mcpError(id, -32602, "battle_facts requires event_id."));
            }

            return res.json(mcpResult(id, mcpText(JSON.stringify(getBattleFacts(eventId), null, 2))));
        }

        if (tool === "ship_battle_summary") {
            const eventId = Number(args.event_id);
            if (!Number.isFinite(eventId)) {
                return res.json(mcpError(id, -32602, "ship_battle_summary requires event_id."));
            }

            return res.json(mcpResult(id, mcpText(JSON.stringify(getShipBattleSummary(eventId), null, 2))));
        }

        if (tool === "attack_mitigation") {
            const eventId = Number(args.event_id);
            if (!Number.isFinite(eventId)) {
                return res.json(mcpError(id, -32602, "attack_mitigation requires event_id."));
            }

            return res.json(mcpResult(id, mcpText(JSON.stringify(getAttackMitigation(eventId, Number(args.limit ?? 100)), null, 2))));
        }

        if (tool === "officer_trigger_summary") {
            const eventId = Number(args.event_id);
            if (!Number.isFinite(eventId)) {
                return res.json(mcpError(id, -32602, "officer_trigger_summary requires event_id."));
            }

            return res.json(mcpResult(id, mcpText(JSON.stringify(getOfficerTriggerSummary(eventId), null, 2))));
        }

        if (tool === "observed_crew_performance") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(await getObservedCrewPerformance(args, client), null, 2))));
        }

        if (tool === "officer_observed_impact") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getOfficerObservedImpact(args, client), null, 2))));
        }

        if (tool === "crew_change_comparison") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(getCrewChangeComparison(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "crew_change_comparison failed."));
            }
        }

        if (tool === "officer_recommendation_context") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getOfficerRecommendationContext(args, client), null, 2))));
        }

        if (tool === "build_differences") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getBuildDifferences(args, client), null, 2))));
        }

        if (tool === "encounter_score_summary") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getEncounterScoreSummary(args, client), null, 2))));
        }

        if (tool === "battle_quality") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getBattleQuality(args, client), null, 2))));
        }

        if (tool === "hostile_kill_count") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(getHostileKillCount(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "hostile_kill_count failed."));
            }
        }

        if (tool === "player_summary") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(getPlayerSummary(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "player_summary failed."));
            }
        }

        if (tool === "leaderboard") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(getLeaderboard(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "leaderboard failed."));
            }
        }

        if (tool === "chat_quick_answer") {
            try {
                return res.json(mcpResult(id, mcpText(getChatQuickAnswer(args, client))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "chat_quick_answer failed."));
            }
        }

        if (tool === "hostile_rep_summary") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(getHostileRepSummary(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "hostile_rep_summary failed."));
            }
        }

        if (tool === "comparison_groups") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getComparisonGroups(args, client), null, 2))));
        }

        if (tool === "group_armadas") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getGroupArmadas(args, client), null, 2))));
        }

        if (tool === "group_armada_participants") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getGroupArmadaParticipants(args, client), null, 2))));
        }

        if (tool === "player_ship_baseline") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getPlayerShipBaseline(args, client), null, 2))));
        }

        if (tool === "battle_evidence") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getBattleEvidence(args, client), null, 2))));
        }

        if (tool === "normalize_player") {
            const player = String(args.player ?? "").trim();
            if (!player) {
                return res.json(mcpError(id, -32602, "normalize_player requires player."));
            }
            return res.json(mcpResult(id, mcpText(JSON.stringify({
                player,
                normalized_player: normalizePlayerDisplayName(player),
            }, null, 2))));
        }

        if (tool === "resolve_question_entities") {
            const question = String(args.question ?? "").trim();
            if (!question) {
                return res.json(mcpError(id, -32602, "resolve_question_entities requires question."));
            }
            return res.json(mcpResult(id, mcpText(JSON.stringify(resolveQuestionEntities(question), null, 2))));
        }

        if (tool === "can_farm_target") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(canFarmTarget(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "can_farm_target failed."));
            }
        }

        if (tool === "analyze_stfc_question") {
            try {
                return res.json(mcpResult(id, mcpText(JSON.stringify(analyzeStfcQuestionTool(args, client), null, 2))));
            } catch (error) {
                return res.json(mcpError(id, -32602, error instanceof Error ? error.message : "analyze_stfc_question failed."));
            }
        }

        if (tool === "mechanics_catalog") {
            return res.json(mcpResult(id, mcpText(JSON.stringify(getMechanicsCatalog(), null, 2))));
        }

        if (tool === "expectation_profile") {
            const encounterType = String(args.encounter_type ?? "").trim();
            if (!encounterType) {
                return res.json(mcpError(id, -32602, "expectation_profile requires encounter_type."));
            }

            const appliesTo = args.applies_to === undefined || args.applies_to === null
                ? undefined
                : String(args.applies_to).trim();
            return res.json(mcpResult(id, mcpText(JSON.stringify(getExpectationProfile(encounterType, appliesTo), null, 2))));
        }

        if (tool === "stat_sources") {
            const statName = String(args.stat_name ?? "").trim();
            if (!statName) {
                return res.json(mcpError(id, -32602, "stat_sources requires stat_name."));
            }

            return res.json(mcpResult(id, mcpText(JSON.stringify(getStatSources(statName), null, 2))));
        }

        if (tool === "enrich_battle") {
            const battleId = Number(args.pk_id ?? args.id);
            if (!Number.isFinite(battleId)) {
                return res.json(mcpError(id, -32602, "enrich_battle requires id or pk_id."));
            }

            const battle = getParsedBattle(battleId);
            if (!battle) {
                return res.json(mcpError(id, 404, `No parsed battle found for id/event_id/battle_id ${battleId}.`));
            }

            return res.json(mcpResult(id, mcpText(summarizeBattle(battle))));
        }

        return res.json(mcpError(id, -32602, `Unknown tool: ${tool}`));
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return res.json(mcpError(id, -32000, message));
    }
}

app.post(["/mcp", "/post", "/sse"], requireMcpApiClient, handleMcpJsonRpcPost);

app.get("/health", (_req, res) => {
    res.json({
        ok: true,
        mode: "python-mcp",
        post_compat: true,
        timestamp: new Date().toISOString(),
    });
});



const server = app.listen(PORT, HOST, () => {
    console.log(`[mcp] TS bridge listening on http://${HOST}:${PORT}/mcp`);
});

server.on("error", (error: NodeJS.ErrnoException) => {
    stopPython();

    if (error.code === "EADDRINUSE") {
        console.error(
            `[mcp] ${HOST}:${PORT} is already in use. Stop the existing MCP bridge or change STFC_MCP_BRIDGE_PORT in .env.`,
        );
        process.exit(1);
    }

    throw error;
});

