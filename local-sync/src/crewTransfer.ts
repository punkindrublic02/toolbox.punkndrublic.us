import { randomUUID } from "node:crypto";
import type { Express, RequestHandler } from "express";
import type Database from "better-sqlite3";

type Catalog = Record<string, any>;
const idPattern = /^[1-9][0-9]{0,18}$/;
export function officerId(value: unknown): string {
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw Error("Officer ID must be an exact integer");
    const id = String(value ?? "");
    if (!idPattern.test(id) || BigInt(id) > 9223372036854775807n) throw Error("Invalid officer ID");
    return id;
}

export function mapCrew(input: any, data: Catalog) {
    const catalog = data.officer ?? {};
    const names = new Map<string, Set<string>>();
    const normalize = (name: string) => name.normalize("NFKC").trim().toLocaleLowerCase("en-US");
    const translations = new Map<string, string>();
    for (const entry of data.translations?.officer_names ?? []) {
        if (entry.key === "officer_name") translations.set(String(entry.id), entry.text);
    }
    for (const [key, officer] of Object.entries(catalog) as [string, any][]) {
        const id = officerId(officer.id ?? key);
        const name = translations.get(String(officer.loca_id)) ?? officer.name;
        if (typeof name !== "string") continue;
        const normalized = normalize(name);
        if (!names.has(normalized)) names.set(normalized, new Set());
        names.get(normalized)!.add(id);
    }
    const resolve = (value: any) => {
        if (value && typeof value === "object" && value.id != null) {
            const id = officerId(value.id);
            if (!catalog[id]) throw Error(`Officer ${id} is not in the game catalog`);
            return id;
        }
        if (typeof value !== "string" || value.length > 160) throw Error("An officer name or ID is required");
        const matches = names.get(normalize(value));
        if (!matches || matches.size !== 1) throw Error(`Officer name is missing or ambiguous: ${value}`);
        return [...matches][0];
    };
    const values = (value: unknown): any[] => {
        if ((Array.isArray(value) && value.length > 7) || (typeof value === "string" && value.length > 2000))
            throw Error("Too many crew seats");
        return Array.isArray(value) ? value : typeof value === "string" ? value.split(/\s*[|·]\s*/).filter(Boolean) : [];
    };
    const captain = resolve(input?.captain);
    const bridge = values(input?.bridge).map(resolve);
    const below = values(input?.below_deck ?? input?.below).map(resolve);
    if (bridge.length !== 2 || below.length > 7) throw Error("Crew requires two bridge seats and at most seven below-deck seats");
    const ids = [captain, ...bridge, ...below];
    if (new Set(ids).size !== ids.length) throw Error("An officer cannot occupy multiple seats");
    return { captain, bridge, below_deck: below, officer_ids: ids };
}

// HTTP polling is account-scoped; never broadcast these requests over the legacy shared mod socket.
export function installCrewTransfer(app: Express, db: Database.Database, auth: RequestHandler, data: Catalog) {
    db.exec(`CREATE TABLE IF NOT EXISTS stfc_crew_transfer_requests (
        request_id TEXT PRIMARY KEY, api_client_id INTEGER NOT NULL, player_id TEXT NOT NULL,
        preset_name TEXT NOT NULL, crew_json TEXT NOT NULL, status TEXT NOT NULL,
        reason TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS idx_crew_transfer_owner
        ON stfc_crew_transfer_requests(api_client_id, player_id, status, created_at);
        CREATE INDEX IF NOT EXISTS idx_crew_transfer_expiry ON stfc_crew_transfer_requests(status,expires_at);`);
    db.exec(`CREATE TABLE IF NOT EXISTS stfc_saved_crews (
        crew_id TEXT PRIMARY KEY, api_client_id INTEGER NOT NULL, player_id TEXT NOT NULL,
        name TEXT NOT NULL, crew_json TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE(api_client_id, player_id, name)
    ); CREATE INDEX IF NOT EXISTS idx_saved_crews_owner ON stfc_saved_crews(api_client_id,player_id);`);
    const owner: RequestHandler = (_req, res, next) => {
        const client = res.locals.apiClient;
        if (!client || !Number.isSafeInteger(client.id) || client.id <= 0) {
            res.status(403).json({ error: "Crew transfer requires an active individual api_clients token" });
            return;
        }
        next();
    };
    const playerFor = (client:any, value:unknown, required=false) => {
        const supplied = value == null ? "" : String(value).trim();
        const mapped = client.player_id ? String(client.player_id) : "";
        if (supplied && !/^[A-Za-z0-9_.-]{1,128}$/.test(supplied)) throw Error("Invalid game player ID");
        if (mapped && supplied && mapped !== supplied) throw Error("Crew belongs to a different player");
        const player = mapped || supplied;
        if (required && !player) throw Error("Game player ID is required for delivery");
        return player;
    };
    const crewName = (value: unknown) => {
        const name = String(value ?? "").trim();
        if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) throw Error("Invalid crew name");
        return name;
    };
    const officerNames = new Map<string, string>();
    const translations = new Map<string, string>();
    for (const entry of data.translations?.officer_names ?? []) {
        if (entry.key === "officer_name") translations.set(String(entry.id), entry.text);
    }
    for (const [key, officer] of Object.entries(data.officer ?? {}) as [string, any][]) {
        officerNames.set(String(officer.id ?? key), translations.get(String(officer.loca_id)) ?? officer.name ?? key);
    }
    const savedWire = (row: any) => {
        const stored = JSON.parse(row.crew_json);
        const officer = (id: string) => ({ id, name: officerNames.get(id) ?? id });
        return { crew_id: row.crew_id, name: row.name, player_id: row.player_id, created_at: row.created_at,
            crew: { captain: officer(stored.captain), bridge: stored.bridge.map(officer),
                below_deck: stored.below_deck.map(officer) } };
    };
    app.get("/mod/crews", auth, owner, (_req, res) => {
        const client = res.locals.apiClient;
        const rows = db.prepare(`SELECT * FROM stfc_saved_crews WHERE api_client_id=?
            ORDER BY name COLLATE NOCASE,crew_id`).all(client.id);
        res.json({ crews: rows.map(savedWire) });
    });
    app.post("/mod/crews", auth, owner, (req, res) => {
        const client = res.locals.apiClient;
        try {
            const crew = mapCrew(req.body?.crew, data), name = crewName(req.body?.name);
            const result = db.transaction(() => {
                const count: any = db.prepare(`SELECT COUNT(*) AS count FROM stfc_saved_crews
                    WHERE api_client_id=?`).get(client.id);
                if (count.count >= 100) return { error: "Your saved crew library is full (100 crews)" };
                if (db.prepare(`SELECT 1 FROM stfc_saved_crews WHERE api_client_id=? AND name=?`)
                    .get(client.id, name)) return { error: "A crew with this name is already saved" };
                const id = randomUUID();
                db.prepare(`INSERT INTO stfc_saved_crews VALUES (?,?,?,?,?,?)`)
                    .run(id, client.id, playerFor(client, null), name, JSON.stringify(crew), Date.now());
                return { saved: savedWire(db.prepare("SELECT * FROM stfc_saved_crews WHERE crew_id=?").get(id)) };
            })();
            if (result.error) return res.status(409).json({ error: result.error });
            res.status(201).json(result.saved);
        } catch (error) {
            res.status(400).json({ error: error instanceof Error ? error.message : "Invalid crew" });
        }
    });
    app.delete("/mod/crews/:id", auth, owner, (req, res) => {
        const client = res.locals.apiClient;
        const result = db.prepare(`DELETE FROM stfc_saved_crews WHERE crew_id=? AND api_client_id=?`)
            .run(String(req.params.id), client.id);
        res.status(result.changes ? 200 : 404).json({ ok: result.changes > 0 });
    });
    const expire = () => {
        const now = Date.now();
        // Normal three-second polling stays read-only unless a request actually expires.
        if (!db.prepare(`SELECT 1 FROM stfc_crew_transfer_requests
            WHERE expires_at <= ? AND status IN ('queued','delivered') LIMIT 1`).get(now)) return;
        db.prepare(`UPDATE stfc_crew_transfer_requests SET status='expired', updated_at=?
            WHERE expires_at <= ? AND status IN ('queued','delivered')`).run(now, now);
    };
    const wire = (row: any) => row ? { request_id: row.request_id, player_id: row.player_id,
        preset_name: row.preset_name, slot_order: 1, crew: JSON.parse(row.crew_json), status: row.status,
        reason: row.reason, expires_at: row.expires_at,
        remaining_ms: Math.max(0, row.expires_at - Date.now()), version: 1 } : null;
    app.post("/mod/crew-requests", auth, owner, (req, res) => {
        const client = res.locals.apiClient;
        try {
            if (req.body?.confirm_replace_slot1 !== true) throw Error("Confirm replacement of native preset Slot 1");
            const player = playerFor(client, req.body?.player_id);
            const crew = mapCrew(req.body?.crew, data);
            const name = String(req.body?.preset_name ?? "Website crew").trim();
            if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) throw Error("Invalid preset name");
            const result = db.transaction(() => {
                expire();
                const pending = db.prepare(`SELECT request_id FROM stfc_crew_transfer_requests
                    WHERE api_client_id=? AND status IN ('queued','delivered') LIMIT 1`)
                    .get(client.id);
                if (pending) return null;
                const now = Date.now(), requestId = randomUUID();
                db.prepare(`INSERT INTO stfc_crew_transfer_requests
                    (request_id,api_client_id,player_id,preset_name,crew_json,status,created_at,expires_at,updated_at)
                    VALUES (?,?,?,?,?,'queued',?,?,?)`).run(requestId, client.id, player, name,
                    JSON.stringify(crew), now, now + 300000, now);
                return wire(db.prepare("SELECT * FROM stfc_crew_transfer_requests WHERE request_id=?").get(requestId));
            })();
            if (!result) return res.status(409).json({ error: "A crew is already awaiting in-game Save; finish it or let it expire" });
            res.status(202).json({ ok: true, request: result });
        } catch (error) {
            res.status(400).json({ error: error instanceof Error ? error.message : "Invalid crew" });
        }
    });
    app.post("/mod/crew-requests/claim", auth, owner, (req, res) => {
        const client = res.locals.apiClient;
        let player:string;
        try {player=playerFor(client,req.body?.player_id,true);} catch {return res.sendStatus(403);}
        const result = db.transaction(() => {
            expire();
            const row: any = db.prepare(`SELECT * FROM stfc_crew_transfer_requests
                WHERE api_client_id=? AND (player_id=? OR player_id='') AND status='queued' ORDER BY created_at LIMIT 1`)
                .get(client.id, player);
            if (!row) return null;
            db.prepare("UPDATE stfc_crew_transfer_requests SET status='delivered',player_id=?,updated_at=? WHERE request_id=?")
                .run(player, Date.now(), row.request_id);
            return wire({ ...row, player_id:player, status: "delivered" });
        })();
        res.json({ ok: true, request: result });
    });
    app.post("/mod/crew-requests/status", auth, owner, (req, res) => {
        const client = res.locals.apiClient;
        let player:string;
        try {player=playerFor(client,req.body?.player_id,true);} catch {return res.sendStatus(403);}
        if (!["submitted", "rejected"].includes(req.body?.status)) return res.sendStatus(400);
        expire();
        const result = db.prepare(`UPDATE stfc_crew_transfer_requests SET status=?,reason=?,updated_at=?
            WHERE request_id=? AND api_client_id=? AND player_id=? AND status='delivered' AND expires_at>?`)
            .run(req.body.status, String(req.body.reason ?? "").slice(0, 200), Date.now(), String(req.body.request_id ?? ""),
                client.id, player, Date.now());
        res.status(result.changes ? 200 : 409).json({ ok: result.changes > 0 });
    });
    app.get("/mod/crew-requests/latest", auth, owner, (_req, res) => {
        const client = res.locals.apiClient;
        expire();
        const row = db.prepare(`SELECT * FROM stfc_crew_transfer_requests WHERE api_client_id=?
            ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(client.id);
        res.json({ ok: true, request: wire(row) });
    });
}
