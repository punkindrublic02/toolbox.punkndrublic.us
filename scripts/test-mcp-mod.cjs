require("tsx/cjs");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const {pathToFileURL} = require("node:url");
const {spawn} = require("node:child_process");
const Database = require("better-sqlite3");
const {installCrewTransfer} = require("../local-sync/src/crewTransfer.ts");
const dir = fs.mkdtempSync(path.join(os.tmpdir(),"mcp-mod-test-"));
const file = path.join(dir,"test.db");
const db = new Database(file);
db.exec(`CREATE TABLE api_clients(id INTEGER PRIMARY KEY,api_key TEXT,player_id TEXT,
    display_name TEXT,alliance_id TEXT,can_read_mcp INTEGER,can_write_mcp INTEGER,is_active INTEGER);
    INSERT INTO api_clients VALUES(1,'owner','p1',NULL,NULL,1,1,1),(2,'reader','p2',NULL,NULL,1,0,1)`);
const app = express();
app.use(express.json());
const auth = (req,res,next) => {
    res.locals.apiClient = db.prepare("SELECT * FROM api_clients WHERE api_key=?").get(req.get("authorization")?.slice(7));
    if (!res.locals.apiClient) return res.sendStatus(401);
    next();
};
installCrewTransfer(app,db,auth,{officer:{1:{name:"Alpha"},2:{name:"Beta"},3:{name:"Gamma"}}});
app.get("/battles/42/insights",auth,(req,res)=>res.json({crewFinder:req.query.crewFinder}));
const api = app.listen(0,"127.0.0.1",async()=>{
    const base = "http://127.0.0.1:"+api.address().port;
    const port = 34000+Math.floor(Math.random()*5000);
    const url = "http://127.0.0.1:"+port;
    fs.writeFileSync(path.join(dir,"stub.cjs"),"");
    const child = spawn(process.execPath,["--import",pathToFileURL(require.resolve("tsx")).href,path.resolve("mcp-server/src/index.ts")],
        {cwd:dir,windowsHide:true,env:{...process.env,STFC_LOCAL_SYNC_URL_DEV:base,STFC_PARSED_DB_PATH:file,
        STFC_MCP_BRIDGE_HOST:"127.0.0.1",STFC_MCP_BRIDGE_PORT:String(port),STFC_PYTHON_PATH:process.execPath,
        STFC_PYTHON_APP:"stub.cjs",STFC_MCP_REQUIRE_API_CLIENT_AUTH:"true"}});
    child.stderr.pipe(process.stderr);
    try {
        for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,100));if(await fetch(url+"/health").catch(()=>null))break;}
        async function rpc(name,args={},token="owner"){
            const res=await fetch(url+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
                body:JSON.stringify({jsonrpc:"2.0",id:1,method:name?"tools/call":"tools/list",params:{name,arguments:args}})});
            const data=await res.json();
            if(data.error)throw Error(data.error.message);
            return name?JSON.parse(data.result.content[0].text):data.result.tools;
        }
        const list=await rpc();
        for(const name of ["recommend_crew","send_crew_to_mod","crew_transfer_status","list_saved_crews","save_crew_preset"])
            assert.ok(list.some(t=>t.name===name));
        assert.equal((await rpc("recommend_crew",{event_id:42})).crewFinder,"1");
        const crew={name:"Test",captain:"Alpha",bridge:["2","Gamma"],below_deck:[]};
        await assert.rejects(rpc("save_crew_preset",crew,"reader"),/read-only/);
        await rpc("save_crew_preset",crew);
        assert.equal((await rpc("list_saved_crews")).crews.length,1);
        assert.equal((await rpc("list_saved_crews",{},"reader")).crews.length,0);
        await assert.rejects(rpc("send_crew_to_mod",crew),/Slot 1/);
        const send={...crew,confirm_replace_slot1:true};
        await assert.rejects(rpc("send_crew_to_mod",send,"reader"),/read-only/);
        const queued=(await rpc("send_crew_to_mod",send)).request;
        assert.equal(queued.status,"queued");
        assert.equal(queued.player_id,"p1");
        assert.deepEqual(queued.crew.officer_ids,["1","2","3"]);
        assert.equal((await rpc("crew_transfer_status",{},"reader")).request,null);
        const mod=async (action,body)=> (await fetch(base+"/mod/crew-requests/"+action,{method:"POST",
            headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify(body)})).json();
        assert.equal((await mod("claim",{})).request.request_id,queued.request_id);
        assert.equal((await rpc("crew_transfer_status")).request.status,"delivered");
        await mod("status",{request_id:queued.request_id,status:"submitted"});
        assert.equal((await rpc("crew_transfer_status")).request.status,"submitted");
        console.log("MCP crew discovery, routing, access, confirmation, save, claim and submission passed");
    } catch(e) { console.error(e); process.exitCode=1; }
    finally {if(child.exitCode===null && !child.signalCode){const done=require("node:events").once(child,"exit");child.kill();await done;} api.close();db.close();fs.unlinkSync(file);fs.unlinkSync(path.join(dir,"stub.cjs"));fs.rmdirSync(dir);}
});

