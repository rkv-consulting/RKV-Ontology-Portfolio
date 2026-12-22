'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {server,replay,signature}=require('../rehearsal/preview.cjs');
const baseline=require('../rehearsal/preview-baseline.json');
const {trials}=require('../team/trials.cjs');

test('simulation library covers the registry and rejects changed evidence',async()=>{
 assert.deepEqual(Object.keys(baseline).sort(),trials.map(t=>t.id).sort());
 assert.equal(signature({elapsedMs:21,id:'x'}),signature({elapsedMs:7,id:'x'}));
 assert.notEqual(signature({id:'x',review:{state:'VERIFIED'}}),signature({id:'x',review:{state:'BLOCKED_STALE'}}));
 await assert.rejects(replay(0,{}),/Evidence mismatch/);
 await assert.rejects(replay(240,baseline),/Unknown case/);
});

test('local interface only runs registered same-origin requests and never issues credit',async t=>{
 const s=server();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 t.after(()=>s.close());
 const origin='http://127.0.0.1:'+s.address().port;
 const post=(n,o=origin)=>fetch(origin+'/run/'+n,{method:'POST',headers:{origin:o}});
 assert.equal((await (await fetch(origin+'/cases')).json()).length,240);
 assert.match(await (await fetch(origin+'/')).text(),/Simulation library/);
 assert.equal((await fetch(origin+'/allcases.cjs')).status,404);
 assert.equal((await post(0,'https://example.org')).status,403);
 assert.equal((await post(240)).status,403);
 const r=await (await post(16)).json();
 assert.equal(r.id,trials[16].id);
 assert.equal(r.status,'BLOCKED');
 assert.equal(r.review.interrupted,true);
 assert.equal(r.signature,baseline[r.id]);
 assert.equal(Object.values(r.actions).reduce((a,b)=>a+b,0),r.records);
});

test('ontology rows agree with the case ledger, including stale owners',async()=>{
 for(const i of [0,8,13,16]){
  const r=await replay(i,baseline),o=r.ontology;
  const d=Buffer.from(o.decisionCodes,'base64'),b=Buffer.from(o.proposalCodes,'base64');
  assert.equal(d.length,2*r.records);assert.equal(b.length,d.length);
  const totals={},states={};
  for(let j=0;j<d.length;j+=2){
   const [action]=o.proposals[b.readUInt16LE(j)];
   totals[action]=(totals[action]||0)+1;
   const state=o.decisions[d.readUInt16LE(j)][5];
   if(state)states[state]=(states[state]||0)+1;
  }
  assert.deepEqual(totals,r.actions);
  assert.equal(states.REAPPROVAL||0,r.shift.stale);
  assert.equal(states.REVIEWED||0,r.shift.receipts);
  assert.equal(states.HELD||0,r.shift.holds);
 }
});

test('startup requires all 240 frozen references without extra IDs',()=>{
 const {validateRegistry}=require('../rehearsal/preview.cjs');
 const {[trials[0].id]:first,...rest}=baseline;
 validateRegistry(baseline);
 for(const invalid of [rest,{...rest,other:first},{...baseline,extra:first},
     {...rest,[trials[0].id]:'invalid'}]){
  assert.throws(()=>validateRegistry(invalid),/Incomplete shift references/);
 }
});

test('readiness describes synthetic workload only and shutdown drains current replay',async t=>{
 const s=server();
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 t.after(()=>s.drain());
 const origin='http://127.0.0.1:'+s.address().port;
 const status=await fetch(origin+'/readyz');
 assert.deepEqual(await status.json(),{mode:'synthetic',cases:240,busy:false});
 assert.equal((await fetch(origin+'/brand.html')).status,404);
 const home=await fetch(origin+'/');
 assert.match(home.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 for(const [,asset] of (await home.text()).matchAll(/(?:src|href)="([^#"]+)"/g)){
  assert.equal((await fetch(origin+'/'+asset)).status,200,asset);
 }
 const started=new Promise(resolve=>s.once('request',resolve));
 const pending=fetch(origin+'/run/0',{method:'POST',headers:{origin}});
 await started;
 const closed=new Promise(resolve=>s.once('close',resolve));
 s.drain();s.drain();
 assert.equal(s.listening,false);
 assert.equal((await (await pending).json()).signature,baseline[trials[0].id]);
 await closed;
});
