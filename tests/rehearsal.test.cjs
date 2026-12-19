'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {SandboxDesk}=require('../lab/destination.cjs');
const {rehearse,allow,withSources}=require('../lab/rehearsal.cjs');
const {EARLY}=require('../lab/controls.cjs');
const {render}=require('../lab/report.cjs');

test('separate commits, lost response, restart, lookup and replay',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const out=path.join(dir,'run');
  const report=await rehearse(out);
  const before=JSON.parse(fs.readFileSync(path.join(out,'before-recovery.json'),'utf8'));
  assert.deepEqual(before.actions.map(a=>a.state),['VERIFIED','UNKNOWN']);
  assert.equal(before.destinationCount,2);
  assert.equal(report.destinationCount,2);
  assert.deepEqual(report.actions.map(a=>[a.customer,a.state,a.receipt]),
    [['C9','VERIFIED','SD-1'],['C7','VERIFIED','SD-2']]);
  assert.equal(report.events.filter(e=>e.event==='DISPATCHING').length,2);
  report.events[0].detail='<script>bad()</script>';
  assert.doesNotMatch(render(report),/<script>bad/);
});

async function context(t) {
  let now=Date.parse(EARLY);
  const clock=()=>now;
  const original=await withSources(EARLY,read=>read(clock));
  const desk=new SandboxDesk(':memory:');
  const options={desk,read:async()=>original,allow,clock,flags:{},calls:0};
  const adapter={
    create(k,p){
      options.calls++;
      if(options.flags.outage) throw Error('unavailable');
      return desk.create(k,p);
    },
    lookup(k){
      const ticket=desk.lookup(k);
      if(options.flags.conflict && ticket) ticket.payload.owner='different';
      return ticket;
    }
  };
  const q=new ReviewQueue(':memory:',{desk:adapter,read:()=>options.read(),clock,
    allow:(...args)=>options.allow(...args)});
  t.after(()=>{q.close();desk.close();});
  const {key,proposal:p}=await q.propose('planner','C7');
  const approve=()=>q.review('manager',key,p.token,true);
  const send=()=>q.dispatch('dispatcher',key);
  return {q,key,p,options,desk,approve,send,original,advance:ms=>{now+=ms;}};
}

test('planner cannot grant approval or select a held customer',async t=>{
  const {q,key,p,options,desk,send}=await context(t);
  await assert.rejects(q.propose('planner','C8'),/No eligible/);
  await assert.rejects(q.dispatch('planner',key),/Permission/);
  assert.throws(()=>q.review('planner',key,p.token,true),/Permission/);
  assert.throws(()=>q.review('manager',key,'different',true),/exact/);
  options.allow=()=>true;
  assert.throws(()=>q.review('planner',key,p.token,true),/Separate/);
  assert.equal(await send(),'PROPOSED');
  assert.equal(q.review('manager',key,p.token,false),'BLOCKED');
  assert.equal(await send(),'BLOCKED');
  assert.equal(desk.count(),0);
});
for(const reason of ['deadline','revoked','payload','evidence']){
  test('block changed '+reason+' at dispatch',async t=>{
    const {approve,options,send,desk,original,advance}=await context(t);
    approve();
    if(reason==='deadline') advance(45*60000);
    if(reason==='revoked') options.allow=(actor)=>actor!=='manager';
    if(reason==='payload'||reason==='evidence'){
      const fresh=structuredClone(original);
      if(reason==='payload') fresh.context.owner='new owner';
      else fresh.fingerprint='changed';
      options.read=async()=>fresh;
    }
    assert.equal(await send(),'BLOCKED');
    assert.equal(desk.count(),0);
  });
}
test('failure on recheck prevents delivery and two competing workers claim once',async t=>{
  const {q,key,approve,options,send,desk,original}=await context(t);
  approve();
  options.read=async()=>{throw Error('stale source');};
  await assert.rejects(send(),/stale source/);
  assert.equal(desk.count(),0);
  assert.equal(q.snapshot().actions[0].state,'QUEUED');
  options.read=async()=>original;
  await Promise.all([send(),send()]);
  assert.equal(options.calls,1);
  assert.equal(q.reconcile('verifier',key),'VERIFIED');
  assert.equal(desk.count(),1);
});
test('expiry during an outage ends deferral',async t=>{
  const {approve,advance,send,options,desk}=await context(t);
  approve();
  options.read=async()=>{advance(61*60000);throw Error('stale source');};
  assert.equal(await send(),'BLOCKED');
  assert.equal(desk.count(),0);
});
for(const fault of ['conflict','outage']){
  test(fault+' leaves a hold with no blind retry',async t=>{
    const {q,key,approve,options,send}=await context(t);
    options.flags[fault]=true;
    approve();
    await send();
    assert.equal(q.reconcile('verifier',key),'UNKNOWN');
    assert.equal(await send(),'UNKNOWN');
    assert.equal(options.calls,1);
    assert.equal(q.snapshot().actions[0].receipt,null);
  });
}

test('recovery files omit free-form event notes and retain audit identifiers',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-export-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const snapshot=ReviewQueue.prototype.snapshot;
  t.mock.method(ReviewQueue.prototype,'snapshot',function(){
    const data=snapshot.call(this);
    return {...data,events:data.events.map(e=>({...e,detail:'INERT-NOTE-'+e.seq}))};
  });
  const out=path.join(dir,'run');
  const raw=await rehearse(out);
  assert.ok(raw.events.length>0);
  assert.equal(raw.events[0].detail,'INERT-NOTE-'+raw.events[0].seq);
  for(const phase of ['before-recovery','after-recovery']){
    const read=ext=>fs.readFileSync(path.join(out,phase+ext),'utf8');
    const html=read('.html'), json=read('.json');
    assert.doesNotMatch(html,/INERT-NOTE/);
    assert.doesNotMatch(json,/INERT-NOTE/);
    const exported=JSON.parse(json);
    assert.ok(exported.events.length>0);
    assert.deepEqual(exported.events,raw.events.slice(0,exported.events.length)
      .map(({seq,at,actor,event,key})=>({seq,at,actor,event,key})));
    if(phase==='after-recovery') assert.equal(exported.events.length,raw.events.length);
    assert.equal(exported.destinationCount,2);
  }
});
