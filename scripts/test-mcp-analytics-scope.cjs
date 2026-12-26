const assert = require('node:assert/strict');
require('tsx/cjs');
const Database = require('better-sqlite3');
const { scopeAnalyticsForFilters, scopeAnalyticsToEvents } = require('../mcp-server/src/analyticsScope.ts');

function fixture() {
    const db = new Database(':memory:');
    db.exec(`
        CREATE TABLE stfc_events(id INTEGER PRIMARY KEY, uploader INTEGER);
        CREATE TABLE stfc_parsed_ships(event_id INTEGER, ship_id TEXT, ship_name TEXT, display_name TEXT, hull_id TEXT);
        CREATE TABLE stfc_parsed_events(event_id INTEGER, damage REAL);
        INSERT INTO stfc_events VALUES (1,1),(2,2),(3,1);
        INSERT INTO stfc_parsed_ships VALUES
          (1,'a','Enterprise','Player','a'),(1,'b','Polaron','NPC','b'),
          (2,'a','Enterprise','Other','a'),(2,'b','Polaron','NPC','b'),
          (3,'c','Voyager','Player','c'),(3,'d','Borg','NPC','d');
        INSERT INTO stfc_parsed_events VALUES (1,10),(1,20),(2,40),(3,500);
        CREATE VIEW stfc_battle_context AS
          SELECT event_id, lower(ship_name) AS target_family FROM stfc_parsed_ships WHERE display_name='NPC';
        CREATE VIEW damage_totals AS SELECT event_id,SUM(damage) AS damage,MIN(rowid) AS first_row
          FROM stfc_parsed_events GROUP BY event_id;
        CREATE VIEW battle_results AS SELECT t.*, e.uploader FROM damage_totals t JOIN stfc_events e ON e.id=t.event_id;
    `);
    return db;
}

for (const filter of [{ opponent: 'Polaron' }, { target_family: 'polaron' }, { ship: 'Enterprise', opponent: 'Polaron' }]) {
    const db = fixture();
    const expected = db.prepare('SELECT * FROM battle_results WHERE event_id IN (1,2) ORDER BY event_id').all();
    scopeAnalyticsForFilters(db, filter);
    assert.deepEqual(db.prepare('SELECT * FROM battle_results ORDER BY event_id').all(), expected);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM stfc_parsed_ships').get().n, 4, 'retain both participants');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM main.stfc_parsed_events').get().n, 4, 'shared data stays intact');
    assert.equal(db.prepare('SELECT SUM(damage) n FROM battle_results WHERE uploader=1').get().n, 30, 'access predicate still works');
    db.close();
}
const missing = fixture();
scopeAnalyticsForFilters(missing, { opponent: 'absent' });
assert.equal(missing.prepare('SELECT COUNT(*) n FROM battle_results').get().n, 0);
missing.close();
const recent = fixture();
scopeAnalyticsToEvents(recent, [3,3]);
assert.equal(recent.prepare('SELECT damage FROM battle_results').get().damage, 500);
recent.close();

// The production detail views nest several aggregates over the same event table.
process.env.DB_PATH = ':memory:';
const { db, initDb } = require('../local-sync/src/db.ts');
try {
    initDb();
    db.exec(`
        INSERT INTO stfc_events(id, type) VALUES (1, 'test'), (2, 'test');
        INSERT INTO stfc_parsed_battles(event_id, initiator_wins, parsed_json)
        VALUES (1, 0, '{}'), (2, 1, '{}');
        INSERT INTO stfc_parsed_ships(event_id, ship_id, side, initial_hhp, final_hhp)
        VALUES (1, '101', 'initiator', 100, 80), (1, '0', 'target', 50, 0),
               (2, '101', 'initiator', 100, 0), (2, '0', 'target', 50, 40);
        INSERT INTO stfc_parsed_events(event_id, round_num, verb, subject, object_id, damage_to_hhp, damage_infusion)
        VALUES (1, 1, 'attack', '101', '0', 50, 50), (1, 1, 'attack', '0', '101', 20, 0),
               (2, 1, 'attack', '0', '101', 100, 0);
    `);
    const views = ['stfc_ship_battle_summary', 'stfc_battle_player_summary', 'stfc_battle_repair_summary', 'stfc_battle_quality'];
    const expected = views.map(view => db.prepare(`SELECT * FROM ${view} WHERE event_id = 1`).all());
    assert.equal(expected[0].length, 2);
    assert.equal(expected[0].find(ship => ship.ship_id === '101').infusion_damage_dealt, 50);
    assert.equal(expected[1][0].inferred_initiator_wins, 1);
    scopeAnalyticsToEvents(db, [1]);
    for (const [index, view] of views.entries()) {
        assert.deepEqual(db.prepare(`SELECT * FROM ${view}`).all(), expected[index], view);
    }
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM stfc_ship_battle_summary WHERE event_id = 1').all();
    assert.ok(plan.some(row => /SEARCH .*idx_stfc_parsed_events.*event_id=/.test(row.detail)),
        'scoped aggregate looks up parsed events by event ID');
} finally {
    db.close();
}
console.log('MCP analytics scope: nested totals, all participants, filters, empty results, rowid, and access predicates passed.');
