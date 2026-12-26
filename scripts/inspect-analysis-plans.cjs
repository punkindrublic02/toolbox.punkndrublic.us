const Database=require('better-sqlite3');
require('tsx/cjs');require('../local-sync/src/env.ts');
const db=new Database(process.env.DB_PATH,{readonly:true,fileMustExist:true,timeout:1000});
try {
    for(const table of ['stfc_recent_ship_builds','stfc_parsed_events'])
        console.log(table,db.prepare(`PRAGMA index_list(${table})`).all().map(x=>x.name));
    const queries={recent:`SELECT s.event_id FROM stfc_recent_ship_builds s
        WHERE s.event_id >= (SELECT coalesce(max(id)-7500,0) FROM stfc_events)
        AND EXISTS(SELECT 1 FROM stfc_events e WHERE e.id=s.event_id AND (e.uploader_api_client_id=1 OR e.uploader_api_client_id IS NULL))
        ORDER BY s.event_id DESC LIMIT 30`,
        scored:`SELECT cb.comparison_key,avg(cb.encounter_score) FROM stfc_encounter_scored_battles cb
        WHERE datetime(cb.battle_time)>=datetime('now','-14 days') GROUP BY cb.comparison_key LIMIT 75`};
    for(const [name,sql] of Object.entries(queries)) {
        const rows=db.prepare('EXPLAIN QUERY PLAN '+sql).all();
        console.log(name,JSON.stringify(rows));
    }
}finally{db.close();}
