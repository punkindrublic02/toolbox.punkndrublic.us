const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process");
const {pathToFileURL}=require("node:url");
require("tsx/cjs");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"crew-mcp-"));
process.env.DB_PATH=path.join(dir,"fixture.db");
const {initDb,db}=require("../local-sync/src/db.ts");
initDb();
db.exec(`
INSERT INTO stfc_events(id,type,uploader_alliance_id) VALUES(1,'test','A'),(2,'test','B'),(3,'test','A');
INSERT INTO stfc_parsed_battles(event_id,initiator_id,target_id,initiator_wins,parsed_json) VALUES(1,'me','mar_f8c6b47e_72',1,'{}'),(2,'me','mar_f8c6b47e_72',1,'{}'),(3,'me','other',0,'{}');
INSERT INTO stfc_parsed_ships(event_id,ship_id,side,ship_name,display_name,initial_hhp,final_hhp) VALUES
(1,101,'initiator','Vengeance','Me',100,70),(1,0,'target','Polaron','Target 1',50,0),
(2,0,'target','Polaron','Target 1',50,0),(3,0,'target','Other','mar_f8c6b47e_71',50,40);
UPDATE stfc_parsed_ships SET player_id='mar_f8c6b47e_72' WHERE side='target' AND event_id IN (1,2);
INSERT INTO stfc_parsed_events(event_id,round_num,verb,subject,object_id,damage_to_hhp) VALUES(1,1,'attack','101','0',50);
`);
const {battleWindow,hostileKey}=require("../mcp-server/src/analyticsScope.ts");
const key="mar_f8c6b47e_72";
assert.equal(hostileKey("mar f8c6b47e 72"),key);
const w=battleWindow(key,{sql:" AND e.uploader_alliance_id=?",params:["A"]},20);
assert.deepEqual(db.prepare(w.sql).all(...w.params),[{event_id:1}]);
db.close();
const port=32000+Math.floor(Math.random()*8000);
fs.writeFileSync(path.join(dir,"stub.cjs"),"");
const child=spawn(process.execPath,["--import",pathToFileURL(require.resolve("tsx")).href,path.resolve("mcp-server/src/index.ts")],{cwd:dir,windowsHide:true,env:{...process.env,STFC_PARSED_DB_PATH:process.env.DB_PATH,STFC_MCP_BRIDGE_HOST:"127.0.0.1",STFC_MCP_BRIDGE_PORT:String(port),STFC_PYTHON_PATH:process.execPath,STFC_PYTHON_APP:"stub.cjs",STFC_MCP_REQUIRE_API_CLIENT_AUTH:"false"}});
child.stderr.on("data",d=>process.stderr.write(d));
const base="http://127.0.0.1:"+port;
async function call(name,args){
 const r=await fetch(base+"/mcp",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",method:"tools/call",params:{name,arguments:args},id:1}),signal:AbortSignal.timeout(12000)});
 const data=await r.json();
 assert.ok(data.result&&!data.result.isError,JSON.stringify(data).slice(0,350));
 return data.result.content[0].text;
}
(async()=>{
 for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,100));if(await fetch(base+"/health").catch(()=>null))break;}
 const recent=await call("recent_battles",{opponent:key});
 assert.match(recent,/battle #1:/);assert.doesNotMatch(recent,/battle #3:/);
 assert.match(await call("recent_battles",{limit:1}),/battle #3:/);
 const rows=JSON.parse(await call("observed_crew_performance",{opponent:key}));
 assert.ok(Array.isArray(rows));
 console.log("MCP HTTP recent, exact hostile, crew worker and scope checks passed.");
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{child.kill()});

