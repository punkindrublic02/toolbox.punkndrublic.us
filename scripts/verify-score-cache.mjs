import assert from 'node:assert/strict';
import '../local-sync/src/env.ts';
import {ReadQueryPool} from '../local-sync/src/readQueries.ts';
const pool=new ReadQueryPool();
try {
    const path=process.env.DB_PATH;
    const first=await pool.query({path,sql:'SELECT event_id FROM stfc_crew_scored_cache_v1 LIMIT 1'});
    if(!first.length)throw Error('No materialized scores to verify');
    const id=first[0].event_id;
    const order=' ORDER BY ship_id,side,opponent_ship_name,opponent_player_id';
    const original=await pool.query({path,sql:'SELECT * FROM stfc_encounter_scored_battles'+order,
        scope:{sql:'SELECT event_id FROM main.stfc_parsed_battles WHERE event_id=?',params:[id]}});
    const cached=await pool.query({path,sql:'SELECT * FROM stfc_crew_scored_cache_v1 WHERE event_id=?'+order,params:[id]});
    assert.deepEqual(cached,original);
    console.log(`Live cache/source comparison passed: ${cached.length} rows, all original scoring columns identical`);
}finally{pool.close();}
