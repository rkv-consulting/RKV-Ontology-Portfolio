'use strict';
// T12-325/326/327 queue regression. Two real ReviewQueue connections share one
// disposable SQLite queue and race the same approved synthetic action. One
// dispatcher loses its role while its source read is still outstanding. The
// remaining authorized dispatcher claims, the receiver commits the ticket but
// the acknowledgment is lost, and a reopened connection reconciles by readback.
//
// Offline and in-process. Every interleaving is driven by explicit promise
// gates (Promise.withResolvers), never by timers or sleeps. The receiver is
// the repository SandboxDesk in its own temp SQLite file. Create attempts are
// counted at the wrapper, because the desk deduplicates by key and would hide
// a second POST behind a single ticket row.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {SandboxDesk}=require('../lab/destination.cjs');
const {assess}=require('../integrations/http/preview.cjs');

const T0=Date.parse('2026-12-17T09:00:00.000Z');
const ROLES={
  pat:['propose','approve'], // may approve others, never their own proposal
  mia:['approve'],
  'd-alpha':['dispatch'],
  'd-beta':['dispatch'],
  vic:['verify'],zoe:['verify']
};

function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-revoked-race-'));
  const file=path.join(dir,'queue.sqlite');
  const desk=new SandboxDesk(path.join(dir,'desk.sqlite'));
  const rows=[{tenant:'demo',id:'K1',customer:'C1',resource:'R1',amount:41000,
    state:'open',planned:10,due:11,ticket:false}];
  const view=assess({rows,pin:{captured_at:new Date(T0).toISOString(),
    time_origin:'2026-12-17T00:00:00.000Z'},asOf:T0,validUntil:T0+3600000});
  const s={file,desk,view,revoked:new Set(),reads:[],attempts:[],gates:new Map(),conns:[]};
  s.allow=(actor,role,tenant)=>tenant==='demo' && !s.revoked.has(actor) &&
    (ROLES[actor]??[]).includes(role);
  // Arm a gate for the next read on a named connection.
  s.hold=label=>{
    const g={entered:Promise.withResolvers(),release:Promise.withResolvers()};
    s.gates.set(label,g);
    return g;
  };
  s.open=label=>{
    const q=new ReviewQueue(file,{
      desk:{
        async create(key,payload) {
          s.attempts.push({conn:label,key});
          desk.create(key,payload); // the receiver commits ...
          if(s.loseAck) throw Error('receiver acknowledgment lost'); // ... the reply never arrives
          return desk.lookup(key);
        },
        lookup:key=>s.lookup ? s.lookup(label,key) : desk.lookup(key)
      },
      read:async()=>{
        s.reads.push(label);
        const g=s.gates.get(label);
        if(g) {
          s.gates.delete(label);
          g.entered.resolve();
          await g.release.promise;
        }
        return s.view;
      },
      allow:s.allow,
      clock:()=>T0+60000
    });
    s.conns.push(q);
    return q;
  };
  t.after(()=>{
    for(const q of s.conns) { try { q.close(); } catch {} }
    desk.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return s;
}

async function approved(s,q) {
  const {key,proposal}=await q.propose('pat','C1');
  // The proposer holds the approve role, so only separation of duties stops this.
  assert.throws(()=>q.review('pat',key,proposal.token,true),/Separate approver required/);
  assert.equal(q.review('mia',key,proposal.token,true),'QUEUED');
  return key;
}

function invariants(s,q,key) {
  const snap=q.snapshot();
  const ev=snap.events.filter(e=>e.key===key);
  const approvals=ev.filter(e=>e.event==='QUEUED');
  assert.deepEqual(approvals.map(e=>e.actor),['mia'],'one approval, not by the proposer');
  assert.ok(!ev.some(e=>e.event==='QUEUED' && e.actor==='pat'),'no self-approval');
  const claims=ev.filter(e=>e.event==='DISPATCHING');
  assert.deepEqual(claims.map(e=>e.actor),['d-beta'],'exactly one claim, by the authorized worker');
  assert.ok(!ev.some(e=>e.actor==='d-alpha'),'revoked worker left no trace');
  assert.deepEqual(s.attempts,[{conn:'B',key}],'exactly one create attempt');
  assert.equal(s.desk.count(),1,'exactly one ticket');
  return {snap,ev};
}

async function race(s,first) {
  const A=s.open('A'), B=s.open('B');
  const key=await approved(s,A);
  const ga=s.hold('A'), gb=s.hold('B');
  const alpha=A.dispatchBatch('d-alpha',[key]);
  const beta=B.dispatchBatch('d-beta',[key]);
  // Both workers passed the pending check and are parked inside their source read.
  await Promise.all([ga.entered.promise,gb.entered.promise]);
  assert.equal(A.snapshot().actions[0].state,'QUEUED');
  s.revoked.add('d-alpha');
  s.loseAck=true;
  if(first==='revoked') {
    ga.release.resolve();
    await assert.rejects(alpha,/Permission denied for dispatch/);
    assert.equal(B.snapshot().actions[0].state,'QUEUED','revoked worker claimed nothing');
    assert.equal(s.attempts.length,0);
    gb.release.resolve();
    assert.deepEqual(await beta,['UNKNOWN']);
  } else {
    gb.release.resolve();
    assert.deepEqual(await beta,['UNKNOWN']);
    ga.release.resolve();
    await assert.rejects(alpha,/Permission denied for dispatch/);
  }
  assert.deepEqual([...s.reads].sort(),['A','A','B'],'one propose read and one read per worker');
  A.close(); B.close();
  return key;
}

async function reopenAndReconcile(s,key) {
  s.loseAck=false;
  const C=s.open('C');
  assert.equal(C.snapshot().actions[0].state,'UNKNOWN','lost acknowledgment survives restart');
  const readsBefore=s.reads.length;
  // No replay before readback: authorized retry is a no-op, revoked retry is refused.
  assert.deepEqual(await C.dispatchBatch('d-beta',[key]),['UNKNOWN']);
  await assert.rejects(C.dispatchBatch('d-alpha',[key]),/Permission denied for dispatch/);
  assert.throws(()=>C.reconcile('d-beta',key),/Permission denied for verify/);
  assert.equal(C.reconcile('vic',key),'VERIFIED');
  const ticket=s.desk.lookup(key);
  assert.equal(C.snapshot().actions[0].receipt,ticket.id);
  // No replay after readback, including once the revoked worker is restored.
  assert.deepEqual(await C.dispatchBatch('d-beta',[key]),['VERIFIED']);
  s.revoked.delete('d-alpha');
  assert.deepEqual(await C.dispatchBatch('d-alpha',[key]),['VERIFIED']);
  assert.equal(C.reconcile('vic',key),'VERIFIED');
  assert.equal(s.reads.length,readsBefore,'held or settled work triggers no further source reads');
  const {snap,ev}=invariants(s,C,key);
  assert.deepEqual(ev.map(e=>[e.event,e.actor]),[
    ['PROPOSED','pat'],['QUEUED','mia'],['DISPATCHING','d-beta'],
    ['UNKNOWN','d-beta'],['VERIFIED','vic']]);
  assert.deepEqual(snap.outcomes,[]);
  assert.deepEqual(snap.disputes,[]);
}

test('revoked dispatcher resumes first: refused, remaining worker claims once, lost ack reconciles',async t=>{
  const s=setup(t);
  const key=await race(s,'revoked');
  await reopenAndReconcile(s,key);
});

test('authorized dispatcher resumes first: revoked worker refused after the claim, no second create',async t=>{
  const s=setup(t);
  const key=await race(s,'authorized');
  await reopenAndReconcile(s,key);
});

for(const first of ['revoked','authorized']) {
  test('revoke verifier during readback, '+first+' lookup returns first',async t=>{
    const s=setup(t);
    const key=await race(s,'authorized');
    const C=s.open('C'), D=s.open('D');
    const gates=new Map(), lookups=[];
    for(const label of ['C','D']) gates.set(label,Promise.withResolvers());
    s.lookup=(label,k)=>{
      assert.equal(k,key);
      lookups.push(label);
      return gates.get(label).promise;
    };
    const stale=C.reconcileAsync('vic',key);
    const live=D.reconcileAsync('zoe',key);
    assert.deepEqual(lookups,['C','D']);
    s.revoked.add('vic');
    const ticket=s.desk.lookup(key);
    const deny=async()=>{
      gates.get('C').resolve(ticket);
      await assert.rejects(stale,/Permission denied for verify/);
    };
    const accept=async()=>{
      gates.get('D').resolve(ticket);
      assert.equal(await live,'VERIFIED');
    };
    if(first==='revoked'){
      await deny();
      assert.equal(D.snapshot().actions[0].state,'UNKNOWN');
      await accept();
    }else{
      await accept();
      await deny();
    }
    C.close(); D.close();
    const E=s.open('E');
    assert.equal(await E.reconcileAsync('zoe',key),'VERIFIED');
    assert.deepEqual(lookups,['C','D']);
    const {snap,ev}=invariants(s,E,key);
    assert.equal(snap.actions[0].receipt,ticket.id);
    assert.deepEqual(ev.filter(e=>e.event==='VERIFIED').map(e=>e.actor),['zoe']);
    assert.equal(ev.some(e=>e.actor==='vic'),false);
    assert.deepEqual(snap.disputes,[]);
    assert.equal(s.reads.length,3);
  });
}
