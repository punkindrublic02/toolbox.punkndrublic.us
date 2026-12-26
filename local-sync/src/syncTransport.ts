import express, { type Express, type RequestHandler } from "express";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

const protobufTypes = new Set([
    "application/x-protobuf", "application/protobuf", "application/vnd.google.protobuf", "application/octet-stream",
]);

/** Capture undecodable binary uploads without falsely reporting a saved battle.
 * This is transport diagnostics, NOT a journal protobuf decoder.
 */
export function installSyncTransport(app: Express, db: Database.Database, authenticate: RequestHandler) {
    db.exec(`CREATE TABLE IF NOT EXISTS stfc_binary_sync_captures (
        id INTEGER PRIMARY KEY,
        api_client_id INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        payload BLOB NOT NULL,
        received_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        UNIQUE(api_client_id, payload_sha256)
    )`);
    const raw = express.raw({ type: () => true, limit: "20mb" });
    app.post(["/submit", "/ingest", "/events"], (req, res, next) => {
        const contentType = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (!protobufTypes.has(contentType)) return next();
        authenticate(req, res, () => {
            raw(req, res, (error) => {
                if (error) return next(error);
                if (!Buffer.isBuffer(req.body) || !req.body.length) {
                    res.status(400).json({ ok: false, accepted: false, error: "Empty binary upload" });
                    return;
                }
                try {
                    const clientId = Number(res.locals.apiClient?.id ?? 0);
                    const hash = createHash("sha256").update(req.body).digest("hex");
                    const captureId = db.transaction(() => {
                        db.prepare(`INSERT INTO stfc_binary_sync_captures
                            (api_client_id, content_type, payload_sha256, payload, received_at)
                            VALUES (?, ?, ?, ?, ?)
                            ON CONFLICT(api_client_id, payload_sha256) DO UPDATE SET
                                attempts = attempts + 1, received_at = excluded.received_at`)
                            .run(clientId, contentType, hash, req.body, new Date().toISOString());
                        const row = db.prepare(`SELECT id FROM stfc_binary_sync_captures
                            WHERE api_client_id = ? AND payload_sha256 = ?`).get(clientId, hash) as { id: number };
                        // Keep storage bounded; never allow unlimited binary accumulation.
                        db.prepare(`DELETE FROM stfc_binary_sync_captures WHERE id NOT IN
                            (SELECT id FROM stfc_binary_sync_captures ORDER BY received_at DESC, id DESC LIMIT 16)`).run();
                        return row.id;
                    })();
                    console.warn(`[sync-upload] client=${clientId} content_type=${contentType} bytes=${req.body.length} capture=${captureId} status=journal_schema_required`);
                    res.status(415).json({
                        ok: false, accepted: false, parsed: false, capture_id: captureId,
                        code: "JOURNAL_PROTOBUF_SCHEMA_REQUIRED",
                        error: "Binary payload captured for diagnosis. No battle saved: the journal protobuf message schema is required to decode it.",
                    });
                } catch (error) {
                    next(error);
                }
            });
        });
    });
}
