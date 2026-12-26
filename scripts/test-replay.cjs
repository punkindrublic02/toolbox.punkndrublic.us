const assert = require("node:assert/strict");
const { parseBattleLog, replayOrder } = require("../src/combatlog/util/battleLog.ts");
const { makeReplay, frameAt } = require("../src/combatlog/util/replay.ts");
for (const name of ["polaron", "polaron-stronghold"]) {
  const rounds = parseBattleLog(require("./fixtures/" + name + "-battle.json").battle_log);
  const events = rounds.flatMap((r) => replayOrder.get(r));
  const ids = new Set(events.flatMap((e) => ("target" in e ? [e.ship, e.target] : [e.ship])));
  const ships = [...ids].map((shipId) => ({
    shipId,
    infoIndex: 0,
    fleetData: { initial_ship_hps: [1e12], initial_ship_shps: [1e10] },
  }));
  const log = makeReplay(rounds, ships);
  assert.equal(log.frames.length, name === "polaron" ? 101 : 39);
  let damage = 0;
  log.frames.forEach((f, i) => {
    assert.equal(frameAt(log, f.start), i);
    assert.equal(f.event, events[i]);
    if (i) assert.equal(f.before, log.frames[i - 1].after);
    const e = f.event;
    if ("target" in e) {
      const target = f.after.find((s) => s.id === e.target);
      assert.equal(target.hull, e.remaining_hull);
      if (e.type === "attack") assert.equal(target.shield, e.remaining_shield);
      damage += e.damage_taken_hhp ?? e.damage_taken_hull + e.damage_taken_shield;
    }
    if ("hull_repaired" in e)
      assert.equal(
        f.after.find((s) => s.id === e.ship).hull,
        f.before.find((s) => s.id === e.ship).hull + e.hull_repaired,
      );
  });
  assert.equal(frameAt(log, log.total), log.frames.length - 1);
  assert.ok(Math.abs(damage - log.frames.at(-1).after.reduce((sum, x) => sum + x.dealt, 0)) < 1);
  console.log(name, events.length, "events passed");
}

const {render}=require("../src/combatlog/util/replayScene.ts");
function shot(kind){
  const ops=[];
  const ctx=new Proxy({}, {get:(_,key)=>(...args)=>{
    ops.push([key,...args]);
    return {addColorStop(){}};
  }});
  const before=[{id:1,side:"initiator",hull:100,dealt:0},{id:2,side:"target",hull:100,dealt:0}];
  render(ctx,{event:{ship:1,target:2,damage_taken_hull:5},round:1,before,after:before,amount:5,mitigated:0},.21,200,new Map(),"",kind,"",new Map(),new Map([[1,{}]]));
  assert.ok(ops.some(op=>op[0]==="drawImage"));
  return ops;
}
const kinetic=shot("KINETIC"),energy=shot("ENERGY");
const torpedo=op=>op[0]==="ellipse" && op[3]===14 && op[4]===8;
const beam=op=>op[0]==="lineTo" && op[1]>400 && op[2]===0;
assert.ok(kinetic.some(torpedo)&&!energy.some(torpedo));
assert.ok(energy.some(beam)&&!kinetic.some(beam));
console.log("Torpedo, beam and portrait drawing passed");

const {buildHull,style}=require("../src/combatlog/util/hulls.ts");
const profiles=new Set();
for(const [art,name] of [[47,"Vengeance"],[147,"Socrates"],[23,"Legionary"],[-1,"Klingon squadron"],[-1,"Borg Cube"],[38,"U.S.S. Enterprise"]]){
  const hull={art,name};
  const vertices=buildHull(hull);
  profiles.add(style(hull));
  assert.ok(vertices.length>0 && vertices.length%30===0);
  assert.ok(vertices.every(Number.isFinite));
  if(art===23)assert.equal(vertices.length/30,4966);
}
assert.equal(profiles.size,6);
console.log("Six 3D profiles passed");
const discovery=buildHull({art:96,name:"U.S.S. Discovery"});
assert.equal(discovery.length/30,23628);
assert.ok(discovery.every(Number.isFinite));
console.log("Discovery mesh passed");
function orbit(t, pitch, player, progress, amount = 5, reduced = false) {
  const ops = [];
  const ctx = new Proxy({}, {get: (_, key) => (...args) => {
    ops.push([key,...args]);
    return {addColorStop(){}};
  }});
  const before = [{id:1,side:"initiator",hull:100,dealt:0},{id:2,side:"target",hull:100,dealt:0}];
  let models;
  const scene = {camera:{pitch,yaw:0,zoom:1},hulls:new Map(),
    renderer:{draw(_,items){models=items;return true;}}};
  render(ctx,{event:{ship:1,target:2,damage_taken_hull:amount},round:1,before,after:before,amount,mitigated:0},
    progress,t,new Map(),"","ENERGY","",new Map(),new Map(),scene,new Set([player]),reduced);
  return {models,alert:ops.some(op=>op[1]==="RED ALERT"),flash:ops.some(op=>op[0]==="strokeRect")};
}
const impact = orbit(4000,1,2,.46);
assert.ok(impact.alert && impact.flash);
assert.ok(!orbit(4000,1,1,.46).alert);
assert.ok(!orbit(4000,1,2,.45).alert);
assert.ok(!orbit(4000,1,2,.46,0).alert);
assert.ok(!orbit(4000,1,2,.46,5,true).flash);
assert.ok(impact.models[0].y < 302 && orbit(4000,-1,2,.46).models[0].y > 302);
assert.ok(orbit(0,1,2,.46).models[0].x < 600 && orbit(11220,1,2,.46).models[0].x > 600);
console.log("Orbit, elevation and player impact alert passed");

const {statusCues} = require("../src/combatlog/util/replayCues.ts");
const data = require("../game-data/all.json");
const fleet = [{shipId:1,side:"initiator"},{shipId:2,side:"target"}];
for(const [officer,ability,name,ship] of [
  [38768657,2723314214,"HULL BREACH",2],
  [107451388,1602353343,"MORALE",1],
  [497650232,1091333371,"BURNING",2],
]){
  const trigger={type:"ability",officer,ability,ship:1};
  assert.deepEqual(statusCues(trigger,fleet,data),[{name,ship}]);
  assert.deepEqual(statusCues({type:"attack",ship:2,target:1,triggers:[trigger]},fleet,data),[{name,ship}]);
}
for(const [shield,hull] of [[5,0],[0,7],[5,7],[0,0]]){
 const labels=[];
 const ctx=new Proxy({}, {get:(_,key)=>(...args)=>{
   if(key==="fillText") labels.push(args[0]);
   return {addColorStop(){}};
 }});
 const before=fleet.map(s=>({...s,id:s.shipId,hull:100,dealt:0}));
 render(ctx,{event:{ship:1,target:2,damage_taken_shield:shield,damage_taken_hull:hull},before,after:before,round:1,amount:hull+shield,mitigated:0},
 .6,1000,new Map(),"","ENERGY","",new Map(),new Map(),undefined,new Set(),false,
 ["BURNING","MORALE","HULL BREACH"].map(name=>({name,ship:2})));
 assert.equal(labels.includes("SHIELD −5"),!!shield);
 assert.equal(labels.includes("HULL −7"),!!hull);
 for(const name of ["BURNING","MORALE","HULL BREACH"])assert.ok(labels.includes(name));
}
console.log("Shield, hull, mixed hits and three officer status cues passed");

const dauntlessId = 754460943;
const dauntlessArt = data.ship[dauntlessId].art_id;
assert.equal(dauntlessArt,159);
const dauntless = {hullId:dauntlessId,art:47,name:"Vengeance"};
assert.equal(style(dauntless),"Dauntless");
assert.equal(style({art:dauntlessArt,name:"Unknown"}),"Dauntless");
assert.equal(style({art:-1,name:"U.S.S. DAUNTLESS"}),"Dauntless");
const mesh = buildHull(dauntless);
assert.ok(mesh.length > 0 && mesh.length%30===0 && mesh.every(Number.isFinite));
assert.notEqual(mesh.length,buildHull({art:38,name:"U.S.S. Enterprise"}).length);
console.log("Dauntless hull, art, name and distinct geometry passed");

const {ships,identify,modelLabel}=require("../src/combatlog/util/shipRegistry.ts");
assert.equal(ships.length,Object.keys(data.ship).length);
const coverage={};
for(const s of ships){
 assert.equal(data.ship[s.hullId].art_id,s.art);
 assert.equal(identify({hullId:s.hullId,art:47,name:"Unknown"}),s);
 assert.equal(identify({art:s.art,name:"Unknown"}),s);
 assert.equal(identify({art:-1,name:s.name.toLowerCase()}),s);
 const vertices=buildHull(s);
 assert.ok(vertices.length && vertices.length%30===0 && vertices.every(Number.isFinite),s.name);
 coverage[modelLabel(s)]=(coverage[modelLabel(s)]||0)+1;
}
console.log("Ship registry passed",coverage);

const {hostiles,hostileFor,finishKey}=require("../src/combatlog/util/shipRegistry.ts");
const counts={};
for(const family of hostiles){
 assert.equal(identify(family),undefined);
 for(const id of family.records)assert.equal(hostileFor(id,null),family);
 const geometry=buildHull(family);
 assert.ok(geometry.length && geometry.length%30===0 && geometry.every(Number.isFinite),family.name);
 counts[style(family)]=(counts[style(family)]||0)+1;
}
for(const h of Object.values(data.hostile))assert.equal(hostileFor(h.id,null).hostileId,h.loca_id);
for(const suffix of ["","2"]){
 const fleet=require("../combatlog-data/example_raw_combat_log"+suffix+".json").journal.target_fleet_data;
 const h=hostileFor(fleet.hull_ids[0],fleet.ref_ids);
 assert.equal(h.hostileId,fleet.ref_ids.loca_id);
 assert.ok(h.records.length);
 console.log(h.name,style(h));
}
assert.equal(finishKey(1,{}),"");
assert.notEqual(finishKey(1,{7:123}),finishKey(2,{7:123}));
assert.notEqual(finishKey(1,{7:123}),finishKey(1,{7:124}));
assert.equal(finishKey(1,{7:123,4:4}),finishKey(1,{4:4,7:123}));
console.log("Hostile and cosmetic tests passed",counts);

async function testModels(){
  const {readFileSync}=require("node:fs");
  const {decodeModel}=require("../src/combatlog/util/glbModel.ts");
  for(const art of [159,47,147,130]){
    const hull=ships.find(s=>s.art===art);
    const file=readFileSync("assets/replay-models/"+hull.hullId+".glb");
    const vertices=await decodeModel(new Uint8Array(file).buffer);
    assert.ok(vertices.length>30000 && vertices.length%30===0);
    const bounds=[0,0,0];
    let lights=0;
    for(let i=0;i<vertices.length;i+=10){
      for(let j=0;j<3;j++)bounds[j]=Math.max(bounds[j],Math.abs(vertices[i+j]));
      if(vertices[i+9]>0)lights++;
    }
    assert.ok(bounds.every(n=>n>5&&n<120)&&lights>0,hull.name);
    console.log(hull.name,"GLB passed",vertices.length/30,"triangles");
  }
}
testModels().catch(error=>{console.error(error);process.exitCode=1;});
