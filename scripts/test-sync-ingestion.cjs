require('tsx/cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const express = require('express');
const http = require('node:http');
const net = require('node:net');
const Database = require('better-sqlite3');
const { normalizeBattlePayload, summarizeSubmitResults } = require('../local-sync/src/battlePayload.ts');
const { normalizeRawJson } = require('../local-sync/src/normalizeRawJson.ts');
const { installSyncTransport } = require('../local-sync/src/syncTransport.ts');

async function main() {
    const journal = JSON.parse(fs.readFileSync('scripts/fixtures/polaron-battle.json', 'utf8'));
    const camel = { ...journal, battleLog: journal.battle_log };
    delete camel.battle_log;
    for (const input of [journal, { journal }, { data: { journal }, names: { 1: 'Player' } }, { journal: camel }, [{ journal }]]) {
        const normalized = normalizeBattlePayload(input);
        assert.deepEqual(normalized.journal.battle_log, journal.battle_log);
        assert.deepEqual(normalizeRawJson(JSON.stringify(input)).journal.battle_log, journal.battle_log);
    }
    assert.equal(normalizeBattlePayload({ journal: { battle_log: 'binary' } }), null);
    assert.equal(normalizeBattlePayload(Buffer.from([10, 2, 1, 2])), null);
    assert.equal(summarizeSubmitResults([{ ok: true, accepted: false, ignored: true }]).accepted, false);
    assert.equal(summarizeSubmitResults([{ ok: true, accepted: true, count: 0, duplicates: 1 }]).accepted, true);
    assert.equal(summarizeSubmitResults([{ ok: true, saved: 1 }]).accepted, true);

    const db = new Database(':memory:');
    const app = express();
    installSyncTransport(app, db, (req, res, next) => {
        if (req.get('stfc-sync-token') !== 'test-token') return res.sendStatus(401);
        res.locals.apiClient = { id: 7 };
        next();
    });
    app.use(express.json());
    app.post('/submit', (req, res) => res.json({ json: normalizeBattlePayload(req.body) !== null }));
    // Exercise Express and body parsing without opening a network connection.
    const request = (headers, body) => new Promise((resolve, reject) => {
        const req = new http.IncomingMessage(new net.Socket());
        req.method = 'POST'; req.url = '/submit';
        req.headers = { ...headers, 'content-length': String(body.length) };
        const res = new http.ServerResponse(req);
        const chunks = [];
        res.write = (chunk) => { chunks.push(Buffer.from(chunk)); return true; };
        res.end = (chunk) => {
            if (chunk) chunks.push(Buffer.from(chunk));
            const text = Buffer.concat(chunks).toString();
            resolve({ status: res.statusCode, json: async () => JSON.parse(text) });
            return res;
        };
        app.handle(req, res, (error) => error ? reject(error) : reject(new Error('Unhandled test request')));
        req.push(body); req.push(null);
    });
    try {
        const bytes = Buffer.from([10, 2, 1, 2]);
        const send = (token, body = bytes) => request({
            'content-type': 'application/x-protobuf', 'stfc-sync-token': token,
        }, body);
        assert.equal((await send('invalid')).status, 401);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM stfc_binary_sync_captures').get().n, 0);
        for (let i = 0; i < 2; i++) {
            const response = await send('test-token');
            assert.equal(response.status, 415);
            const result = await response.json();
            assert.equal(result.accepted, false);
            assert.equal(result.parsed, false);
            assert.ok(result.capture_id);
        }
        const stored = db.prepare('SELECT * FROM stfc_binary_sync_captures').all();
        assert.equal(stored.length, 1);
        assert.deepEqual(stored[0].payload, bytes);
        assert.equal(stored[0].attempts, 2);
        assert.equal((await send('test-token', Buffer.alloc(0))).status, 400);
        for (let i = 0; i < 17; i++) await send('test-token', Buffer.from([10, 1, i]));
        assert.equal(db.prepare('SELECT COUNT(*) n FROM stfc_binary_sync_captures').get().n, 16);
        const response = await request({ 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ journal })));
        assert.deepEqual(await response.json(), { json: true });
    } finally {
        db.close();
    }
    console.log('PASS: journal normalization, truthful acceptance, authenticated binary preservation, deduplication, retention, and JSON transport.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
