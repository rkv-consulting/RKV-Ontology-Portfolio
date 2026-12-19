'use strict';
// T19-539..544 synthetic purchase-order recovery drill (500000 USD cents).
// Offline, disposable SQLite only: a caller ledger file and a separate
// receiver file in a fresh temp directory, removed after each test. The
// receiver commits, the acknowledgment times out, the UNKNOWN state survives a
// restart, resend is refused, and only an independent read-only lookup that
// matches tenant, operation, order, currency, amount and owner verifies.
// Absence and every mismatch escalate with zero notifications.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {SyntheticPOReceiver,ReceiverReadback,PORecoveryDrill,checkDrill,drillOrder,keyOf,DRILL}=
  require('../lab/po-recovery-drill.cjs');

function setup(t,order=drillOrder()) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-po-drill-'));
  const s={dir,ledgerFile:path.join(dir,'ledger.sqlite'),receiverFile:path.join(dir,'receiver.sqlite'),order};
  s.receiver=new SyntheticPOReceiver(s.receiverFile);
  s.drill=new PORecoveryDrill(s.ledgerFile);
  s.restart=()=>{ s.drill.close(); s.drill=new PORecoveryDrill(s.ledgerFile); s.drill.recover(); };
  s.readback=()=>{ const r=new ReceiverReadback(s.receiverFile); t.after(()=>r.close()); return r; };
  s.check=()=>checkDrill({snapshot:s.drill.snapshot(),receiverCommits:s.receiver.commits,
    receiverRows:s.receiver.count()});
  t.after(()=>{ s.drill?.close(); s.receiver?.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  s.key=s.drill.prepare(order);
  return s;
}

// Commit then lose the acknowledgment, then restart the caller.
function lostAck(t,order) {
  const s=setup(t,order);
  assert.equal(s.drill.send(s.key,s.receiver,{loseAck:true}),'UNKNOWN');
  assert.equal(s.receiver.count(),1,'receiver committed before the ack was lost');
  s.restart();
  return s;
}

test('T19-539 receiver commits, acknowledgment times out, UNKNOWN persists through restart',t=>{
  const s=lostAck(t);
  const snap=s.drill.snapshot();
  assert.deepEqual(snap.drills.map(d=>[d.state,d.sends,d.ack_receipt]),[['UNKNOWN',1,null]]);
  assert.deepEqual(snap.events.map(e=>[e.event,e.detail]),[['PREPARED',null],['SENDING',null],['UNKNOWN','ack_timeout']]);
  assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/drill is UNKNOWN/);
  assert.deepEqual(s.check(),[]);
});

test('T19-539 a crash after SENDING is recovered as UNKNOWN, never PREPARED',t=>{
  const s=setup(t);
  const db=new DatabaseSync(s.ledgerFile);
  try { db.prepare("UPDATE drills SET state='SENDING',sends=1 WHERE op_key=?").run(s.key); } finally { db.close(); }
  s.restart();
  assert.equal(s.drill.snapshot().drills[0].state,'UNKNOWN');
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden/);
  assert.equal(s.receiver.commits,0);
});

test('T19-542 resend is forbidden before and after restart, and the ledger schema refuses a second send',t=>{
  const s=lostAck(t);
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden: drill is UNKNOWN/);
  s.restart();
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden/);
  const db=new DatabaseSync(s.ledgerFile);
  try {
    assert.throws(()=>db.prepare('UPDATE drills SET sends=2 WHERE op_key=?').run(s.key),/CHECK constraint/);
  } finally { db.close(); }
  assert.equal(s.receiver.commits,1);
  assert.equal(s.receiver.count(),1);
  assert.deepEqual(s.check(),[]);
});

test('T19-540/541/543 independent lookup matching every field verifies with independent evidence',t=>{
  const s=lostAck(t);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  s.restart();
  const out=s.drill.verifiedOutcome(s.key,s.readback());
  assert.equal(out.receipt,'PO-1');
  assert.deepEqual(out.evidence,{source:'independent_lookup',receipt:'PO-1',opKey:s.key,tenant:'demo',
    operation:DRILL.operation,orderId:'SYN-PO-0001',currency:'USD',amountCents:500000,owner:'ops-drill-owner'});
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED','terminal state is stable');
  assert.equal(s.drill.snapshot().notifications,0);
  assert.deepEqual(s.check(),[]);
});

test('T19-544 absence on the receiver escalates without notification',t=>{
  const s=setup(t);
  assert.equal(s.drill.send(s.key,{commit(){throw Error('socket reset before commit');}}),'UNKNOWN');
  s.restart();
  assert.equal(s.drill.reconcile(s.key,s.readback()),'ESCALATED');
  const snap=s.drill.snapshot();
  assert.deepEqual(snap.drills.map(d=>[d.state,d.escalation]),[['ESCALATED','absent']]);
  assert.equal(snap.notifications,0);
  assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/ESCALATED/);
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden/);
  assert.equal(s.receiver.count(),0);
});

for(const [field,column,value] of [
  ['tenant','tenant','other'],
  ['operation','operation','purchase_order.cancel'],
  ['orderId','order_id','SYN-PO-9999'],
  ['currency','currency','EUR'],
  ['amountCents','amount_cents',500001],
  ['owner','owner','someone-else'],
]) {
  test(`T19-541/544 a receiver ${field} mismatch escalates without notification`,t=>{
    const s=lostAck(t);
    s.receiver.tamper(s.key,column,value);
    assert.equal(s.drill.reconcile(s.key,s.readback()),'ESCALATED');
    const snap=s.drill.snapshot();
    assert.deepEqual(snap.drills.map(d=>[d.state,d.escalation]),[['ESCALATED','mismatch:'+field]]);
    assert.equal(snap.notifications,0);
    assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/ESCALATED/);
    assert.deepEqual(s.check(),[]);
  });
}

test('T19-541/544 a receipt that disagrees with the lost-then-later acknowledgment escalates',t=>{
  const s=setup(t);
  assert.equal(s.drill.send(s.key,s.receiver),'CONFIRMED_BY_ACK');
  const db=new DatabaseSync(s.ledgerFile);
  try { db.prepare("UPDATE drills SET ack_receipt='PO-77' WHERE op_key=?").run(s.key); } finally { db.close(); }
  assert.equal(s.drill.reconcile(s.key,s.readback()),'ESCALATED');
  assert.equal(s.drill.snapshot().drills[0].escalation,'mismatch:receipt');
});

test('T19-543 an acknowledgment alone or a non-independent lookup never verifies',t=>{
  const s=setup(t);
  assert.equal(s.drill.send(s.key,s.receiver),'CONFIRMED_BY_ACK');
  assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/CONFIRMED_BY_ACK/);
  const forged={find:()=>[{source:'independent_lookup',receipt:'PO-1',opKey:s.key,...s.order}]};
  assert.throws(()=>s.drill.reconcile(s.key,forged),/independent receiver lookup/);
  s.restart();
  assert.equal(s.drill.snapshot().drills[0].state,'CONFIRMED_BY_ACK');
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  assert.equal(s.drill.verifiedOutcome(s.key,s.readback()).evidence.source,'independent_lookup');
});

test('T19-544 scope guards: only the synthetic 500000 USD-cent order on disposable files',t=>{
  const s=setup(t);
  for(const [patch,re] of [
    [{amountCents:500001},/500000/],[{currency:'EUR'},/USD/],[{tenant:'acme'},/tenant/],
    [{operation:'payment.capture'},/operation/],[{synthetic:false},/synthetic/],
    [{orderId:'PO-REAL-1'},/synthetic/],[{owner:''},/owner/],[{email:'x@y'},/unexpected/],
  ]) assert.throws(()=>s.drill.prepare(drillOrder(patch)),re);
  assert.throws(()=>new PORecoveryDrill(':memory:'),/absolute/);
  assert.throws(()=>new SyntheticPOReceiver(path.join(path.parse(os.tmpdir()).root,'rkv-po-drill-guard.sqlite')),/temp directory/);
  assert.equal(s.drill.snapshot().drills.length,1);
});

// Failing controls: deliberately broken traces must be reported by the same
// invariant checker the clean runs pass.
test('failing controls: the invariant checker flags resend, ack-only verification, duplicates and notification',()=>{
  const clean={op_key:keyOf(drillOrder()),state:'VERIFIED',sends:1,evidence_source:'independent_lookup'};
  const base={snapshot:{drills:[clean],events:[],notifications:0},receiverCommits:1,receiverRows:1};
  assert.deepEqual(checkDrill(base),[]);
  const controls=[
    [{snapshot:{...base.snapshot,drills:[{...clean,sends:2}]},receiverCommits:2},/resent/],
    [{snapshot:{...base.snapshot,drills:[{...clean,evidence_source:null}]}},/without independent evidence/],
    [{receiverRows:2},/duplicate/],
    [{snapshot:{...base.snapshot,notifications:1}},/notification/],
  ];
  for(const [patch,re] of controls) {
    const defects=checkDrill({...base,...patch});
    assert.ok(defects.some(d=>re.test(d)),`control not caught: ${re}`);
  }
});

for(const loseAck of [true,false]) test('T19-542 late send completion preserves recovered verification, loseAck='+loseAck,t=>{
  const s=setup(t);
  const peer=new PORecoveryDrill(s.ledgerFile);
  t.after(()=>peer.close());
  let competed=false;
  const state=s.drill.send(s.key,{commit(order){
    const ack=s.receiver.commit(order);
    assert.throws(()=>peer.send(s.key,s.receiver),/Resend forbidden/);
    assert.equal(peer.recover(),1);
    assert.equal(peer.reconcile(s.key,s.readback()),'VERIFIED');
    competed=true;
    if(loseAck) throw Error('late timeout');
    return ack;
  }});
  assert.ok(competed);
  assert.equal(state,'VERIFIED');
  s.restart();
  assert.equal(s.drill.verifiedOutcome(s.key,s.readback()).receipt,'PO-1');
  assert.deepEqual(s.drill.snapshot().events.map(e=>e.event),['PREPARED','SENDING','UNKNOWN','VERIFIED']);
  assert.equal(s.receiver.commits,1);
});

test('T19-540 a substituted lookup cannot verify a missing order',t=>{
  const s=lostAck(t), reader=s.readback();
  s.receiver.remove(s.key);
  reader.find=()=>[{source:'independent_lookup',receipt:'PO-1',opKey:s.key,...s.order}];
  assert.equal(s.drill.reconcile(s.key,reader),'ESCALATED');
});

test('T19-543 inconsistent stored evidence cannot support a verified outcome',t=>{
  const s=lostAck(t);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  const db=new DatabaseSync(s.ledgerFile);
  try { db.exec("UPDATE drills SET evidence_json=json_set(evidence_json,'$.amountCents',1)"); }
  finally { db.close(); }
  assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/evidence/);
});

test('T19-544 unavailable lookup retains uncertainty without replay',t=>{
  const s=lostAck(t), reader=new ReceiverReadback(s.receiverFile);
  reader.close();
  assert.equal(s.drill.reconcile(s.key,reader),'UNKNOWN');
  s.restart();
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden/);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  assert.equal(s.receiver.commits,1);
});

test('T19-540 ledger and receiver cannot share a file or link',t=>{
  const s=setup(t);
  const link=path.join(s.dir,'link');
  fs.symlinkSync(s.receiverFile,link);
  assert.throws(()=>new PORecoveryDrill(link),/file/);
  assert.throws(()=>new PORecoveryDrill(s.receiverFile),/file/);
  assert.throws(()=>new SyntheticPOReceiver(s.ledgerFile),/file/);
});

test('T19-542 two independent workers compete for one send',{timeout:15000},async t=>{
  const {Worker}=require('node:worker_threads');
  const s=setup(t);
  const barrier=new SharedArrayBuffer(4);
  const gate=new Int32Array(barrier);
  const jobs=[0,1].map(()=>new Promise((resolve,reject)=>{
    const worker=new Worker(`
      const {parentPort,workerData:w}=require('node:worker_threads');
      const {PORecoveryDrill,SyntheticPOReceiver}=require(w.module);
      const d=new PORecoveryDrill(w.ledger), receiver=new SyntheticPOReceiver(w.receiver);
      const gate=new Int32Array(w.barrier);
      if(Atomics.add(gate,0,1)===1) Atomics.notify(gate,0);
      else if(Atomics.wait(gate,0,1,5000)==='timed-out') throw Error('peer unavailable');
      let result;
      try { result=d.send(w.key,receiver,{loseAck:true}); }
      catch(e) { if(!/^Resend forbidden/.test(e.message)) throw e; result='refused'; }
      finally { d.close(); receiver.close(); }
      parentPort.postMessage([result,receiver.commits]);
    `,{eval:true,workerData:{barrier,module:require.resolve('../lab/po-recovery-drill.cjs'),
      ledger:s.ledgerFile,receiver:s.receiverFile,key:s.key}});
    t.after(()=>worker.terminate());
    worker.once('error',reject);
    let result;
    worker.once('message',message=>{ result=message; });
    worker.once('exit',code=>code===0 && result ? resolve(result) : reject(Error('worker failed')));
  }));
  assert.deepEqual((await Promise.all(jobs)).sort(),[['UNKNOWN',1],['refused',0]]);
  s.restart();
  assert.equal(s.receiver.count(),1);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
});

test('T19-542 reordered fields reuse the same intent but a changed owner conflicts',t=>{
  const s=lostAck(t);
  const reordered=Object.fromEntries(Object.entries(s.order).reverse());
  assert.equal(s.drill.prepare(reordered),s.key);
  assert.throws(()=>s.drill.prepare({...reordered,owner:'different'}),/conflict/);
  assert.equal(s.drill.snapshot().events.length,3);
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden/);
});

test('T19-543 a locally consistent but unissued receipt fails fresh confirmation',t=>{
  const s=lostAck(t);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  const db=new DatabaseSync(s.ledgerFile);
  try {
    db.exec("UPDATE drills SET evidence_json=json_set(evidence_json,'$.receipt','PO-9'); UPDATE drill_events SET detail='PO-9' WHERE event='VERIFIED'");
  } finally { db.close(); }
  s.restart();
  assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/evidence/);
  assert.throws(()=>s.drill.reconcile(s.key,s.readback()),/evidence/);
  assert.equal(s.receiver.commits,1);
});

test('T19-543 a historical verification cannot replace a current receiver check',t=>{
  const s=lostAck(t);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  assert.throws(()=>s.drill.verifiedOutcome(s.key),/lookup/);
  s.receiver.remove(s.key);
  assert.throws(()=>s.drill.verifiedOutcome(s.key,s.readback()),/evidence/);
  assert.throws(()=>s.drill.send(s.key,s.receiver),/Resend forbidden/);
});

test('T19-544 unavailable receiver leaves a durable readback handoff without notifications',t=>{
  const s=lostAck(t), reader=new ReceiverReadback(s.receiverFile);
  reader.close();
  assert.equal(s.drill.reconcile(s.key,reader),'UNKNOWN');
  s.restart();
  assert.deepEqual(s.drill.handoff(),[{key:s.key,reason:'UNKNOWN',instruction:'Check receiver. Do not resend.'}]);
  assert.equal(s.drill.snapshot().notifications,0);
  assert.equal(s.drill.reconcile(s.key,s.readback()),'VERIFIED');
  assert.deepEqual(s.drill.handoff(),[]);
});
