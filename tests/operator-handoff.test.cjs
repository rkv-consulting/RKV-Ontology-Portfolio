'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {assess}=require('../integrations/http/preview.cjs');

// Synthetic only. C0..C4 each hold one $5,000 order (500000 cents).
async function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-handoff-'));
  const file=path.join(dir,'queue.sqlite');
  const now=Date.parse('2026-12-17T09:00:00.000Z');
  const rows=[0,1,2,3,4,5].map(i=>({tenant:'demo',id:'K'+i,customer:'C'+i,resource:'R1',
    amount:500000,state:'open',planned:10,due:11,ticket:false}));
  const view=assess({rows,pin:{captured_at:new Date(now).toISOString(),
    time_origin:'2026-12-17T00:00:00.000Z'},asOf:now,validUntil:now+3600000});
  const s={file,writes:0,collide:true,lookups:0,calls:[],
    grants:new Set(['propose','approve','dispatch','verify','outcome'])};
  const tickets=new Map();
  const open=()=>new ReviewQueue(file,{
    read:async()=>view,clock:()=>now,
    allow:(actor,role,tenant)=>{ s.calls.push([actor,role,tenant]); return tenant==='demo' && actor===role && s.grants.has(role); },
    desk:{
      create(key,payload) {
        s.writes++;
        if(payload.customer==='C3') throw Error('timeout');
        tickets.set(key,{key,payload,id:'desk-'+payload.customer});
      },
      lookup(key) {
        s.lookups++;
        const ticket=tickets.get(key);
        return s.collide && ticket?.payload.customer==='C1' ? {...ticket,id:'desk-C0'} : ticket;
      }
    }
  });
  s.q=open();
  t.after(()=>{ s.q?.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  s.restart=()=>{ s.q.close(); s.q=null; s.q=open(); };
  const proposals=await s.q.proposeBatch('propose',rows.map(r=>r.customer));
  s.keys=proposals.map(({key,proposal},i)=>{
    s.q.review('approve',key,proposal.token,i!==5); // C5 declined -> BLOCKED
    return key;
  });
  await s.q.dispatchBatch('dispatch',s.keys);
  assert.equal(s.q.reconcile('verify',s.keys[0]),'VERIFIED');
  assert.equal(s.q.reconcile('verify',s.keys[1]),'UNKNOWN'); // disputes desk-C0 with C0
  assert.equal(s.q.reconcile('verify',s.keys[4]),'VERIFIED');
  s.q.recordOutcome('outcome',s.keys[4],{tenant:'demo',customer:'C4',receipt:'desk-C4',
    orderIds:['K4'],result:'completed',reference:'proof-4',occurredAt:new Date(now).toISOString()});
  s.dump=()=>{
    const db=new DatabaseSync(file,{readOnly:true});
    try {
      return ['actions','events','reviews','outcomes','receipt_disputes']
        .map(t=>db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all().map(r=>({...r})));
    } finally { db.close(); }
  };
  return s;
}

const resendFree=item=>item.resend===false && item.manualReview===true && /do not resend/i.test(item.guidance) &&
  /manual review/i.test(item.guidance) && item.guidance.includes('Look up '+item.key);

test('handoff lists only unresolved approved synthetic actions with key, owner and exposure',async t=>{
  const s=await setup(t);
  const [c0,c1,c2,c3]=s.keys;
  const before=s.dump(), writes=s.writes, lookups=s.lookups;
  const list=s.q.handoff('verify');
  assert.deepEqual(list.map(i=>[i.key,i.state]),[[c0,'DISPUTED'],[c1,'DISPUTED'],[c2,'DISPATCHING'],[c3,'UNKNOWN']]);
  for(const item of list) {
    assert.deepEqual(Object.keys(item).sort(),
      ['approvedEvidence','exposureCents','guidance','key','manualReview','owner','resend','state']);
    assert.equal(item.approvedEvidence,true);
    assert.equal(item.exposureCents,500000);
    assert.equal(item.owner,s.q.snapshot().actions.find(a=>a.key===item.key).owner);
    assert.ok(resendFree(item),item.guidance);
  }
  const text=JSON.stringify(list);
  for(const banned of ['desk-C','proof-','receipt":','Rechecked','No reliable','orderIds','K0','credit"','outcome'])
    assert.ok(!text.includes(banned),banned);
  assert.deepEqual(s.dump(),before,'handoff must not write');
  assert.equal(s.writes,writes);
  assert.equal(s.lookups,lookups);
  assert.ok(s.calls.some(c=>c[1]==='verify' && c[2]==='demo'));
});

test('role revocation denies the handoff without writes and never hides approved items',async t=>{
  const s=await setup(t);
  const before=s.dump();
  s.grants.delete('verify');
  assert.throws(()=>s.q.handoff('verify'),/Permission denied for verify/);
  assert.throws(()=>s.q.handoff('dispatch'),/Permission denied for verify/);
  assert.throws(()=>s.q.handoff('outcome'),/Permission denied/);
  assert.throws(()=>s.q.handoff(''),/Permission denied/);
  assert.deepEqual(s.dump(),before);
  s.grants.add('verify');
  // Revoking the approving manager does not erase persisted approved evidence
  // or move work that already left the queue.
  s.grants.delete('approve');
  s.restart();
  const list=s.q.handoff('verify');
  assert.equal(list.length,4);
  assert.ok(list.every(i=>i.approvedEvidence && i.exposureCents===500000));
  assert.deepEqual(s.dump(),before);
  // Revocation after restart also fails closed.
  s.grants.delete('verify');
  s.restart();
  assert.throws(()=>s.q.handoff('verify'),/Permission denied/);
  assert.deepEqual(s.dump(),before);
});

test('handoff survives restart, drops only items resolved by lookup and never resends',async t=>{
  const s=await setup(t);
  const [c0,c1,c2,c3]=s.keys;
  const first=s.q.handoff('verify');
  s.restart();
  assert.deepEqual(s.q.handoff('verify'),first);
  const writes=s.writes;
  s.collide=false;
  assert.equal(s.q.reconcile('verify',c2),'VERIFIED');
  assert.equal(s.q.reconcile('verify',c3),'UNKNOWN'); // no ticket at desk: still unresolved
  assert.equal(s.q.reconcile('verify',c1),'VERIFIED'); // corrected readback cannot lift a dispute
  s.restart();
  const after=s.q.handoff('verify');
  assert.deepEqual(after.map(i=>[i.key,i.state]),[[c0,'DISPUTED'],[c1,'DISPUTED'],[c3,'UNKNOWN']]);
  assert.equal(s.writes,writes,'no resend during recovery');
});

test('tenant boundary and tampered approvals fail closed in the handoff',async t=>{
  const s=await setup(t);
  const [,,c2,c3]=s.keys;
  const db=new DatabaseSync(s.file);
  try {
    const row=db.prepare('SELECT proposal FROM actions WHERE key=?').get(c3);
    const p=JSON.parse(row.proposal);
    const foreign={...p,key:p.key.replace(/^demo\//,'other/'),payload:{...p.payload,tenant:'other'}};
    db.prepare("INSERT INTO actions(key,proposal,state,proposer,manager) VALUES(?,?,'UNKNOWN','propose','approve')")
      .run(foreign.key,JSON.stringify(foreign));
    db.prepare('DELETE FROM reviews WHERE key=?').run(c2);
  } finally { db.close(); }
  s.restart();
  const list=s.q.handoff('verify');
  assert.ok(!list.some(i=>i.key.startsWith('other/')));
  const stale=list.find(i=>i.key===c2);
  assert.deepEqual([stale.state,stale.owner,stale.exposureCents,stale.approvedEvidence],
    ['DISPATCHING',null,null,false]);
  assert.ok(resendFree(stale) && /does not match/.test(stale.guidance));
  assert.equal(list.length,4);
});
