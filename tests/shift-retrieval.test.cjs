'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {retrieve,tokens}=require('../lab/shift-retrieval.cjs');

const tenants=Array.from({length:500},(_,i)=>'demo-'+i);
const own=(tenant,i)=>({
  property:[{tenant,id:'shared',unit:'UNIT-'+i+'-X',category:'heating',urgent:true},
    {tenant,id:'shared-2',unit:'UNIT-'+i+'-Y',category:'plumbing',urgent:false}],
  slots:[{tenant,id:'shared-slot',capacity:1}],
  visits:[{tenant,id:'VISIT-'+i+'-A',slotId:'shared-slot',eligible:true,declined:false},
    {tenant,id:'VISIT-'+i+'-B',slotId:'shared-slot',eligible:true,declined:false}]
});
// Foreign rows reuse every ID and match every query word, so they would win
// the ranking and the cutoff if they ever reached the scorer.
const foreign=(tenant,j)=>({
  property:[{tenant,id:'shared',unit:'boiler-leak-heating-urgent-F'+j,category:'heating',urgent:true}],
  slots:[{tenant,id:'shared-slot',capacity:99}],
  visits:[{tenant,id:'booked-capacity-F'+j,slotId:'shared-slot',eligible:true,declined:false}]
});
const build=(i,withForeign)=>{
  const tenant=tenants[i],parts=[own(tenant,i)];
  if(withForeign) for(const [j,t] of tenants.entries()) if(j!==i) parts.push(foreign(t,j));
  const pick=k=>parts.flatMap(p=>p[k]);
  return {tenant,scope:'demo',property:{requests:pick('property')},fieldService:{slots:pick('slots'),requests:pick('visits')}};
};
const queries=[['property-coordinator','boiler leak heating urgent'],['field-dispatcher','booked capacity available'],
  ['supervisor','urgent booked heating']];
const FORBIDDEN=/"(tenant|counts|excluded|role|handoff|score|scope)"/;

// The invariant every retriever must satisfy for tenant i.
function invariant(fn,i) {
  const tenant=tenants[i];
  const dirty=build(i,true),clean=build(i,false);
  for(const [role,query] of queries) for(const limit of [1,2,5]) {
    const principal={tenant,active:true,role};
    const got=fn(dirty,principal,query,limit);
    assert.deepEqual(got,fn(clean,principal,query,limit),'foreign rows changed rank or cutoff');
    const text=JSON.stringify(got);
    assert.doesNotMatch(text,/-F\d+/,'foreign marker leaked');
    for(const m of text.match(/(?:UNIT|VISIT)-\d+-[A-Z]/g)||[]) assert.equal(m.split('-')[1],String(i),'other tenant marker '+m);
    assert.doesNotMatch(text,FORBIDDEN);
    for(const entry of got) assert.deepEqual(Object.keys(entry).sort(),['item','name']);
  }
}

// Failing control: a retriever that ranks raw input rows without scoping.
function leakyControl(input,principal,query,limit=5) {
  const terms=new Set(tokens(query));
  return input.property.requests.map(item=>({name:'property',item:{...item},
    score:Object.values(item).filter(v=>typeof v==='string').flatMap(tokens).filter(w=>terms.has(w)).length}))
    .filter(r=>r.score).sort((a,b)=>b.score-a.score).slice(0,limit).map(({name,item})=>({name,item}));
}

let checks=0,controlsCaught=0,denials=0,roleSwitches=0;
const digest=createHash('sha256');
for(const i of tenants.keys()) {
  invariant(retrieve,i); checks+=queries.length*3;
  assert.throws(()=>invariant(leakyControl,i),assert.AssertionError); controlsCaught++;

  const tenant=tenants[i],input=build(i,true);
  // Expected own results with limit 1.
  const coord=retrieve(input,{tenant,active:true,role:'property-coordinator'},'boiler leak heating urgent',1);
  assert.deepEqual(coord.map(e=>[e.name,e.item.unit,e.item.decision]),[['property','UNIT-'+i+'-X','URGENT']]);
  const disp=retrieve(input,{tenant,active:true,role:'field-dispatcher'},'booked',5);
  assert.deepEqual(disp.map(e=>[e.item.id,e.item.decision]),[['VISIT-'+i+'-A','BOOKED']],'foreign capacity must not book B');

  // Role switches on one principal object: each call is evaluated afresh.
  const p={tenant,active:true,role:'supervisor'},q='urgent booked heating plumbing';
  const names=()=>[...new Set(retrieve(input,p,q,20).map(e=>e.name))].sort();
  assert.deepEqual(names(),['fieldService','property']);
  p.role='field-dispatcher'; assert.deepEqual(names(),['fieldService']);
  p.role='property-coordinator'; assert.deepEqual(names(),['property']);
  p.role='commerce-case-analyst'; assert.deepEqual(names(),[]);
  p.role='supervisor'; assert.deepEqual(names(),['fieldService','property']);
  roleSwitches+=5;
  // Cutoff: the top two of the full own ranking, in the same deterministic order.
  const full=retrieve(input,{tenant,active:true,role:'supervisor'},q,20);
  // Score 2 first, then score-1 ties in evidence group order, then item order.
  assert.deepEqual(full.map(e=>e.item.unit||e.item.id),['UNIT-'+i+'-X','VISIT-'+i+'-A','UNIT-'+i+'-Y']);
  assert.deepEqual(retrieve(input,{tenant,active:true,role:'supervisor'},q,2),full.slice(0,2));
  assert.deepEqual(retrieve(input,{tenant,active:true,role:'supervisor'},q),full);

  // Denial and revocation, including after a successful call.
  for(const bad of [{...p,active:false},{...p,tenant:tenants[(i+1)%500]},{...p,role:'unknown'},null,undefined])
    {assert.throws(()=>retrieve(input,bad,q),/denied/i); denials++;}
  p.active=false; assert.throws(()=>retrieve(input,p,q),/denied/i); denials++;
  for(const scope of ['prod','live',undefined]) {assert.throws(()=>retrieve({...input,scope},{tenant,active:true,role:'supervisor'},q),/scope/); denials++;}

  digest.update(JSON.stringify([coord,disp]));
}

// Malformed query and limit are rejected before any evidence is read.
const ok={tenant:'demo-0',active:true,role:'supervisor'},input=build(0,false);
const badQueries=['','   ','---',5,null,undefined,['heating'],{},'x'.repeat(201)];
const badLimits=[0,-1,1.5,'5',21,NaN,Infinity,null];
for(const query of badQueries) assert.throws(()=>retrieve(input,ok,query),/query/);
for(const limit of badLimits) assert.throws(()=>retrieve(input,ok,'heating',limit),/limit/);
// Validation happens first: a bad query with a revoked principal reports the query.
assert.throws(()=>retrieve(input,{...ok,active:false},''),/query/);
assert.equal(retrieve(input,ok,'heating').length<=5,true);
assert.deepEqual(retrieve(input,ok,'nomatchword'),[]);
// Returned items are copies; mutating them cannot alter later results.
const first=retrieve(input,ok,'heating',1); first[0].item.unit='TAMPERED';
assert.equal(retrieve(input,ok,'heating',1)[0].item.unit,'UNIT-0-X');

console.log(`${checks} foreign-isolation rank/cutoff checks, ${controlsCaught} failing controls caught, `+
  `${roleSwitches} role switches, ${denials} denials, ${badQueries.length+badLimits.length+1} malformed inputs rejected. `+
  `digest ${digest.digest('hex').slice(0,16)}`);

// A later commerce line ties the first manufacturing reservation. Group
// precedence must win even when the limit bisects the tie.
for (const [i,tenant] of tenants.entries()) {
  const other=tenants[(i+1)%tenants.length];
  const line=lineId=>({lineId,qty:1,coveredQty:0,reversedQty:0});
  const data={tenant,scope:'demo',commerce:{orders:[
    {tenant,id:'Order',lines:[line('First'),line('Tie-'+i)]},
    {tenant:other,id:'Order',lines:[line('Tie-Foreign')]}]},
    manufacturing:{
      lots:[{tenant,id:'Lot',sku:'A',quality:'hold'},{tenant:other,id:'Lot',sku:'A',quality:'pass'}],
      inventory:[{tenant,sku:'A',onHand:2},{tenant:other,sku:'A',onHand:99}],
      reservations:[{tenant,id:'Tie',sku:'A',lotId:'Lot',qty:1},
        {tenant:other,id:'Tie-Foreign',sku:'A',lotId:'Lot',qty:1}]}};
  const top=(role,limit)=>retrieve(data,{tenant,role,active:true},'tie foreign',limit)
    .map(({name,item})=>[name,item.lineId||item.id]);
  const expected=[['commerce','Tie-'+i],['manufacturing','Tie']];
  assert.deepEqual(top('supervisor',1),expected.slice(0,1));
  assert.deepEqual(top('supervisor',2),expected);
  assert.deepEqual(top('commerce-case-analyst',2),expected.slice(0,1));
  assert.deepEqual(top('quality-planner',2),expected.slice(1));
}
console.log('2000 commerce and manufacturing ranking assertions passed');
