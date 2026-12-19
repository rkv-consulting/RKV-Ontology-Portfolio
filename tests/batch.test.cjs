'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {ReviewQueue}=require('../lab/queue.cjs');
const {SandboxDesk}=require('../lab/destination.cjs');
const {assess}=require('../integrations/http/preview.cjs');
const {digest}=require('../integrations/http/pair.cjs');

const start=Date.parse('2026-12-17T09:00:00.000Z');
function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-batch-'));
  const file=path.join(dir,'queue.sqlite');
  const desk=new SandboxDesk(path.join(dir,'desk.sqlite'));
  const rows=Array.from({length:25},(_,i)=>({
    tenant:'demo',id:'K'+i,customer:'C'+i,resource:'R1',amount:35000+i,
    state:'open',planned:10,due:11,ticket:false
  }));
  const view=assess({rows,pin:{captured_at:new Date(start).toISOString(),
    time_origin:'2026-12-17T00:00:00.000Z'},asOf:start,validUntil:start+3600000});
  const s={file,view,desk,reads:0,writes:0,now:start,paused:false,customers:rows.map(r=>r.customer)};
  const queues=[];
  s.open=(isCurrent)=>{
    const q=new ReviewQueue(file,{
      isCurrent,
      desk:{
        async create(key,payload) {
          s.writes++;
          const ticket=desk.create(key,payload);
          if(s.afterWrite) await s.afterWrite(ticket);
          return ticket;
        },
        lookup:key=>s.lookup ? s.lookup(key) : desk.lookup(key)
      },
      read:async()=>{
        s.reads++;
        if(s.onRead) await s.onRead();
        return s.view;
      },
      allow:(a,role,tenant)=>tenant==='demo' && a===role && !(s.paused && role==='dispatch') &&
        !(s.verifierRevoked && role==='verify'),
      clock:()=>s.now
    });
    queues.push(q);
    return q;
  };
  s.q=s.open();
  t.after(()=>{
    for(const q of queues) q.close();
    desk.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  s.approve=async (ids=['C0','C1'])=>{
    const actions=await s.q.proposeBatch('propose',ids,s.view.fingerprint);
    return actions.map(({key,proposal})=>{
      s.q.review('approve',key,proposal.token,true);
      return key;
    });
  };
  return s;
}

test('25 proposals and 25 dispatches use two reads total, retries use none',async t=>{
  const s=setup(t);
  const keys=await s.approve(s.customers);
  assert.equal(s.reads,1);
  const sent=await s.q.dispatchBatch('dispatch',keys);
  assert.deepEqual(sent,Array(25).fill('DISPATCHING'));
  assert.equal(s.reads,2);
  for(const key of keys) assert.equal(s.q.reconcile('verify',key),'VERIFIED');
  assert.deepEqual(await s.q.dispatchBatch('dispatch',keys),Array(25).fill('VERIFIED'));
  assert.equal(s.reads,2);
  assert.equal(s.writes,25);
  assert.equal(s.desk.count(),25);
  assert.deepEqual(s.q.snapshot().outcomes,[]);
});

test('stale suggestions or a single ineligible proposal leave no partial batch',async t=>{
  const s=setup(t);
  await assert.rejects(s.q.proposeBatch('propose',['C0'],'earlier'),/Stale decision/);
  await assert.rejects(s.q.proposeBatch('propose',['C0','missing']),/No eligible/);
  assert.deepEqual(s.q.snapshot().actions,[]);
  assert.deepEqual(s.q.snapshot().events,[]);
});

test('versioned views require a positive synchronous source-head check',async t=>{
  const s=setup(t);
  s.view.version='snapshot-v1';
  for(const check of [undefined,()=>false,async()=>true]) {
    await assert.rejects(s.open(check).propose('propose','C0'),/Snapshot unavailable/);
  }
  assert.equal(s.q.snapshot().actions.length,0);
  let head=s.view.version;
  const q=s.open(v=>v===head);
  const row=await q.propose('propose','C0');
  assert.equal(row.proposal.evidence.snapshotVersion,head);
  head='snapshot-v2';
  assert.throws(()=>q.review('approve',row.key,row.proposal.token,true),/superseded/);
  assert.equal(q.snapshot().actions[0].state,'PROPOSED');
});

test('head moves during a POST, stopping later claims until fresh evaluation',async t=>{
  const s=setup(t);
  let head=s.view.version='snapshot-v1';
  s.q=s.open(v=>v===head);
  const keys=await s.approve();
  s.afterWrite=async()=>{head='snapshot-v2';};
  await assert.rejects(s.q.dispatchBatch('dispatch',keys),/superseded/);
  assert.equal(s.writes,1);
  assert.equal(s.desk.lookup(keys[1]),null);
  assert.deepEqual(s.q.snapshot().actions.map(a=>a.state),['DISPATCHING','QUEUED']);
  // The committed action still needs readback. A changed snapshot cannot
  // borrow an earlier approval even when the forecast itself is unchanged.
  assert.equal(s.q.reconcile('verify',keys[0]),'VERIFIED');
  s.view.version=head;
  assert.deepEqual(await s.q.dispatchBatch('dispatch',keys),['VERIFIED','BLOCKED']);
  assert.equal(s.writes,1);
});

test('repeated approvals are idempotent and a changed vote is rejected',async t=>{
  const s=setup(t);
  const {key,proposal:p}=await s.q.propose('propose','C0');
  for(let i=0;i<2;i++) assert.equal(s.q.review('approve',key,p.token,true),'QUEUED');
  assert.equal(s.q.snapshot().events.length,2);
  assert.throws(()=>s.q.review('approve',key,p.token,false),/Conflicting/);
  assert.throws(()=>s.q.review('approve',key,'different',true),/exact/);
});

test('a replacement proposal and recomputed digest cannot borrow approval',async t=>{
  const s=setup(t);
  const [key,second]=await s.approve();
  const db=new DatabaseSync(s.file);
  try {
    const p=JSON.parse(db.prepare('SELECT proposal FROM actions WHERE key=?').get(key).proposal);
    p.payload.owner='other';
    const {key:k,payload,evidence}=p;
    p.token=digest({key:k,payload,evidence});
    db.prepare('UPDATE actions SET proposal=? WHERE key=?').run(JSON.stringify(p),key);
  } finally {db.close();}
  assert.deepEqual(await s.q.dispatchBatch('dispatch',[key,second]),['BLOCKED','DISPATCHING']);
  assert.equal(s.desk.lookup(key),null);
  assert.equal(s.writes,1);
});

test('racing connections, overlapping keys and a lost response commit once per key',async t=>{
  const s=setup(t);
  const keys=await s.approve();
  const other=s.open();
  s.afterWrite=async ticket=>{if(ticket.key===keys[0]) throw Error('response lost');};
  await Promise.all([
    s.q.dispatchBatch('dispatch',[...keys,keys[0]]),
    other.dispatchBatch('dispatch',keys.slice().reverse())
  ]);
  assert.equal(s.writes,2);
  assert.deepEqual(await s.q.dispatchBatch('dispatch',keys),['UNKNOWN','DISPATCHING']);
  for(const k of keys) assert.equal(other.reconcile('verify',k),'VERIFIED');
  assert.equal(s.desk.count(),2);
});

test('pause after first write stops the remainder, delayed retry respects current approval',async t=>{
  const s=setup(t);
  const keys=await s.approve();
  s.afterWrite=()=>{s.paused=true;};
  await assert.rejects(s.q.dispatchBatch('dispatch',keys),/Permission/);
  assert.equal(s.writes,1);
  assert.deepEqual(s.q.snapshot().actions.map(a=>a.state),['DISPATCHING','QUEUED']);
  assert.equal(s.q.reconcile('verify',keys[0]),'VERIFIED');
  s.paused=false;
  s.now+=3600000;
  assert.deepEqual(await s.q.dispatchBatch('dispatch',keys),['VERIFIED','BLOCKED']);
  assert.equal(s.writes,1);
});

test('freshness and approval rechecked after a delayed read',async t=>{
  const s=setup(t);
  const keys=await s.approve();
  s.onRead=()=>{s.now+=3600000;};
  assert.deepEqual(await s.q.dispatchBatch('dispatch',keys),['BLOCKED','BLOCKED']);
  assert.equal(s.writes,0);
});

test('asynchronous lookup rechecks permission and cannot overwrite a competing confirmation',async t=>{
  const s=setup(t);
  const [key]=await s.approve(['C0']);
  await s.q.dispatch('dispatch',key);
  s.lookup=async()=>{throw Error('service unavailable');};
  assert.equal(await s.q.reconcileAsync('verify',key),'UNKNOWN');
  s.lookup=async k=>{s.verifierRevoked=true;return s.desk.lookup(k);};
  await assert.rejects(s.q.reconcileAsync('verify',key),/Permission/);
  assert.equal(s.q.snapshot().actions[0].state,'UNKNOWN');
  s.verifierRevoked=false;
  let finish;
  s.lookup=()=>new Promise(resolve=>{finish=resolve;});
  const delayed=s.q.reconcileAsync('verify',key);
  s.lookup=async k=>s.desk.lookup(k);
  assert.equal(await s.open().reconcileAsync('verify',key),'VERIFIED');
  finish(null);
  assert.equal(await delayed,'VERIFIED');
  assert.equal(s.q.snapshot().events.filter(e=>e.event==='VERIFIED').length,1);
});

test('outcomes require linked operator evidence and persist independently of receipts',async t=>{
  const s=setup(t);
  const [key,other]=await s.approve();
  await s.q.dispatchBatch('dispatch',[key,other]);
  s.now+=60000;
  const proof={tenant:'demo',customer:'C0',receipt:s.desk.lookup(key).id,
    orderIds:['K0'],result:'completed',reference:'carrier/123',occurredAt:new Date(s.now).toISOString()};
  const record=p=>s.q.recordOutcome('outcome',key,p);
  assert.throws(()=>record(proof),/Verified ticket/);
  s.q.reconcile('verify',key);
  s.q.reconcile('verify',other);
  assert.throws(()=>s.q.recordOutcome('verify',key,proof),/Permission/);
  for(const x of [{tenant:'wrong'},{customer:'other'},{receipt:'wrong'},{orderIds:['K1']},
    {reference:''},{reference:proof.receipt},{result:'open'},{money:999},
    {occurredAt:new Date(start-1).toISOString()},{occurredAt:new Date(s.now+1).toISOString()}])
    assert.throws(()=>record({...proof,...x}),/Expected|time outside/);
  const one=record(proof);
  assert.deepEqual(record(proof),one);
  assert.throws(()=>record({...proof,result:'cancelled'}),/Conflicting/);
  const cancellation={...proof,customer:'C1',receipt:s.desk.lookup(other).id,orderIds:['K1'],result:'cancelled'};
  assert.throws(()=>s.q.recordOutcome('outcome',other,cancellation),/reused/);
  const two=s.q.recordOutcome('outcome',other,{...cancellation,reference:'carrier/456'});
  const snapshot=s.open().snapshot();
  assert.deepEqual(snapshot.outcomes,[one,two]);
  assert.deepEqual(snapshot.actions.map(a=>a.state),['VERIFIED','VERIFIED']);
  assert.equal(snapshot.events.filter(e=>e.event==='OUTCOME').length,2);
});
