import type Database from "better-sqlite3";

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Keep every row for the selected battles, before aggregate views scan attacks.
 * TEMP views are connection-local; the shared database and its views stay intact.
 */
export function scopeAnalyticsToEvents(db: Database.Database, eventIds: number[], sourceTables?: ReadonlySet<string>) {
    const createdViews: string[] = [];
    const cleanup = () => {
        for (const name of [...createdViews].reverse()) db.exec(`DROP VIEW IF EXISTS temp.${quote(name)}`);
        db.exec("DROP TABLE IF EXISTS temp.mcp_analytics_events");
    };
    db.exec("CREATE TEMP TABLE mcp_analytics_events (event_id INTEGER PRIMARY KEY)");
    try {
    const insert = db.prepare("INSERT OR IGNORE INTO mcp_analytics_events VALUES (?)");
    db.transaction(() => {
        for (const id of eventIds) insert.run(id);
    })();

    const schema = db.prepare(`
        SELECT name, type, sql FROM main.sqlite_master
        WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
    `).all() as Array<{ name: string; type: string; sql: string }>;

    for (const table of schema.filter((entry) => entry.type === "table")) {
        if (sourceTables && !sourceTables.has(table.name)) continue;
        const columns = db.prepare(`PRAGMA main.table_info(${quote(table.name)})`).all() as Array<{ name: string }>;
        const key = columns.some((column) => column.name === "event_id")
            ? "event_id" : table.name === "stfc_events" ? "id" : null;
        if (!key) continue;
        // Some analytics use pe.rowid to order attacks with the same event index.
        const rowid = /\bWITHOUT\s+ROWID\b/i.test(table.sql) ? "" : "rowid AS rowid, ";
        db.exec(`CREATE TEMP VIEW ${quote(table.name)} AS
            SELECT ${rowid}* FROM main.${quote(table.name)}
            WHERE ${quote(key)} IN (SELECT event_id FROM mcp_analytics_events)`);
        createdViews.push(table.name);
    }
    // Main-schema views resolve main tables. Recreate their definitions in TEMP
    // so every dependency, including nested aggregates, uses the scoped rows.
    for (const view of schema.filter((entry) => entry.type === "view")) {
        db.exec(view.sql.replace(/^CREATE\s+VIEW\b/i, "CREATE TEMP VIEW"));
        createdViews.push(view.name);
    }
    return cleanup;
    } catch (error) {
        cleanup();
        throw error;
    }
}

/** Metadata selects a superset; callers still apply all original filters. */
export function scopeAnalyticsForFilters(db: Database.Database, args: Record<string, unknown>) {
    if (args.event_id !== undefined && args.event_id !== null && Number.isFinite(Number(args.event_id))) {
        scopeAnalyticsToEvents(db, [Number(args.event_id)]);
        return;
    }
    const query = analyticsFilterQuery(args);
    if (!query) return;
    const ids=db.prepare(query.sql).all(...query.params) as Array<{event_id:number}>;
    scopeAnalyticsToEvents(db,ids.map(r=>r.event_id));
}

export function analyticsFilterQuery(args:Record<string,unknown>) {
    const filters = [args.ship, args.opponent]
        .map((value) => String(value ?? "").trim()).filter(Boolean);
    const family = String(args.target_family ?? "").trim();
    if (!filters.length && !family) return;
    const conditions = filters.map(() => `event_id IN (
        SELECT event_id FROM main.stfc_parsed_ships
        WHERE ship_name LIKE ? OR display_name LIKE ? OR CAST(ship_id AS TEXT) LIKE ? OR hull_id LIKE ?
    )`);
    const params = filters.flatMap((value) => Array(4).fill(`%${value}%`));
    if (family) {
        conditions.push("event_id IN (SELECT event_id FROM main.stfc_battle_context WHERE target_family LIKE ?)");
        params.push(`%${family}%`);
    }
    return {sql:`SELECT DISTINCT event_id FROM main.stfc_parsed_ships
        WHERE ${conditions.join(" AND ")}`,params};
}

// Internal hostile IDs must be literal matches. LIKE treats every underscore as a wildcard.
export function hostileKey(value: unknown) {
    const raw = String(value ?? "").trim().toLowerCase();
    return /^mar[_ ]+[a-z0-9]+[_ ]+\d+$/.test(raw) ? raw.replace(/ +/g, "_") : null;
}
export function battleWindow(key: string | null, scope: {sql:string; params:unknown[]}, limit: number) {
    const source = key ? `(
        SELECT DISTINCT event_id FROM stfc_parsed_ships INDEXED BY idx_stfc_parsed_ships_player_event
        WHERE player_id=? AND side='target'
    )` : "stfc_parsed_battles";
    return {
        sql: `SELECT b.event_id FROM ${source} b CROSS JOIN stfc_events e ON e.id=b.event_id
              WHERE 1=1 ${scope.sql} ORDER BY b.event_id DESC LIMIT ?`,
        params: [...(key ? [key] : []),...scope.params,limit]
    };
}
