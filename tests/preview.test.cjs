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
