'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {assess}=require('../integrations/http/preview.cjs');

async function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-dispute-'));
  const file=path.join(dir,'queue.sqlite');
  const now=Date.parse('2026-12-17T09:00:00.000Z');
  const rows=[0,1,2].map(i=>({tenant:'demo',id:'K'+i,customer:'C'+i,resource:'R1',
    amount:35000,state:'open',planned:10,due:11,ticket:false}));
  const view=assess({rows,pin:{captured_at:new Date(now).toISOString(),
    time_origin:'2026-12-17T00:00:00.000Z'},asOf:now,validUntil:now+3600000});
  const s={file,writes:0,collide:true};
  const tickets=new Map();
  const open=()=>new ReviewQueue(file,{
    read:async()=>view,allow:(actor,role)=>actor===role,clock:()=>now,
    desk:{
      create(key,payload) {
        s.writes++;
        tickets.set(key,{key,payload,id:'desk-'+payload.customer});
      },
      lookup(key) {
        const ticket=tickets.get(key);
        const record=s.collide && ticket.payload.customer==='C1' ? {...ticket,id:'desk-C0'} : ticket;
        return s.delay ? new Promise(resolve=>{ s.release=()=>resolve(record); }) : record;
      }
    }
  });
  s.q=open();
  t.after(()=>{
    s.q?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  s.restart=()=>{ s.q.close(); s.q=null; s.q=open(); };
  const proposals=await s.q.proposeBatch('propose',rows.map(row=>row.customer));
  s.keys=proposals.map(({key,proposal})=>{
    s.q.review('approve',key,proposal.token,true);
    return key;
  });
  await s.q.dispatchBatch('dispatch',s.keys);
  s.record=i=>s.q.recordOutcome('outcome',s.keys[i],{tenant:'demo',customer:'C'+i,
    receipt:'desk-C'+i,orderIds:['K'+i],result:'completed',reference:'proof-'+i,
    occurredAt:new Date(now).toISOString()});
  assert.equal(s.q.reconcile('verify',s.keys[0]),'VERIFIED');
  return s;
}

test('a receipt dispute blocks both actions across restarts and corrected readbacks',async t=>{
  const s=await setup(t);
  const [a,b,c]=s.keys;
  assert.equal(await s.q.reconcileAsync('verify',b),'UNKNOWN');
  assert.throws(()=>s.record(0),/disputed/i);
  assert.throws(()=>s.record(1),/disputed/i);
  s.restart();
  assert.equal(s.q.reconcile('verify',b),'UNKNOWN');
  const initial=s.q.snapshot();
  assert.deepEqual(initial.actions.map(row=>row.state),['DISPUTED','DISPUTED','DISPATCHING']);
  assert.deepEqual(initial.actions.map(row=>row.receipt),['desk-C0',null,null]);
  assert.deepEqual(initial.disputes.map(d=>[d.receipt,d.holder,d.claimant]),[['desk-C0',a,b]]);
  assert.deepEqual(initial.events.filter(e=>e.event==='RECEIPT_DISPUTED').map(e=>e.key),[a,b]);
  s.collide=false;
  s.q.reconcile('verify',b);
  await s.q.dispatchBatch('dispatch',s.keys);
  assert.equal(s.writes,3);
  s.restart();
  assert.throws(()=>s.record(0),/disputed/i);
  assert.throws(()=>s.record(1),/disputed/i);
  const after=s.q.snapshot();
  assert.deepEqual(after.actions.slice(0,2).map(r=>[r.state,r.readbackState,r.receipt]),
    [['DISPUTED','VERIFIED','desk-C0'],['DISPUTED','VERIFIED','desk-C1']]);
  assert.deepEqual(after.disputes,initial.disputes);
  assert.equal(s.q.reconcile('verify',c),'VERIFIED');
  const other=s.record(2);
  assert.deepEqual(s.q.snapshot().outcomes,[other]);
});

test('a late receipt dispute removes prior credit while preserving the exact attestation and events',async t=>{
  const s=await setup(t);
  const prior=s.record(0);
  assert.deepEqual(s.q.snapshot().outcomes,[prior]);
  assert.equal(s.q.reconcile('verify',s.keys[1]),'UNKNOWN');
  s.restart();
  const snap=s.q.snapshot();
  assert.deepEqual(snap.outcomes,[]);
  assert.deepEqual(snap.disputedOutcomes,[prior]);
  assert.equal(snap.events.filter(e=>e.event==='OUTCOME').length,1);
  assert.throws(()=>s.record(0),/disputed/i);
  const db=new DatabaseSync(s.file);
  try {
    assert.equal(db.prepare('SELECT source_ref FROM outcomes WHERE key=?').get(s.keys[0]).source_ref,prior.reference);
  } finally { db.close(); }
});

test('a delayed collision still quarantines both outcomes after another lookup wins',async t=>{
  const s=await setup(t);
  const claimant=s.keys[1];
  s.delay=true;
  const delayed=s.q.reconcileAsync('verify',claimant);
  s.delay=s.collide=false;
  assert.equal(s.q.reconcile('verify',claimant),'VERIFIED');
  const proofs=[s.record(0),s.record(1)];
  s.release();
  await delayed;
  s.restart();
  const snap=s.q.snapshot();
  assert.deepEqual(snap.outcomes,[]);
  assert.deepEqual(snap.disputedOutcomes,proofs);
  assert.deepEqual(snap.actions.slice(0,2).map(a=>a.receipt),['desk-C0','desk-C1']);
  assert.deepEqual(snap.actions.slice(0,2).map(a=>a.state),['DISPUTED','DISPUTED']);
});

test('a legacy collision lacking its original receipt association blocks migration',async t=>{
  const s=await setup(t);
  const db=new DatabaseSync(s.file);
  try {
    db.exec('DROP TABLE IF EXISTS receipt_disputes');
    db.prepare("INSERT INTO events(at,actor,event,key,detail) VALUES(?,?,'UNKNOWN',?,?)")
      .run('2026-12-17T09:00:00.000Z','verify',s.keys[1],
        'Receipt already belongs to another action. Escalate both for human review.');
  } finally { db.close(); }
  assert.throws(()=>s.restart(),/receipt.*manual review/i);
});
