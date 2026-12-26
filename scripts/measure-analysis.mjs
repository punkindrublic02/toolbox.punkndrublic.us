import {ReadQueryPool} from '../local-sync/src/readQueries.ts';
import '../local-sync/src/env.ts';
const pool=new ReadQueryPool(6000);
try {
    for(const sql of [
        'SELECT count(*) AS n,min(battle_time) AS first,max(battle_time) AS last FROM stfc_parsed_battles',
        "SELECT count(*) AS n FROM stfc_parsed_battles WHERE battle_time>=date('now','-14 days')",
        'SELECT count(*) AS n FROM stfc_recent_ship_builds',
    ]) {
        const started=performance.now();
        try {console.log(JSON.stringify({sql,rows:await pool.query({path:process.env.DB_PATH,sql}),ms:Math.round(performance.now()-started)}));}
        catch(error){console.log(error.message);}
    }
}finally{pool.close();}
