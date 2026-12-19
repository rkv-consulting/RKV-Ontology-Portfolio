'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {ConditionalDesk}=require('../lab/destination.cjs');
const {assess}=require('../integrations/http/preview.cjs');

// Synthetic internal review only. Neither the ticket nor its receipt moves money.
test('5000 dollar exposure: lost reply, uncertain lookup, human escalation and exact recovery',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-recovery-'));
  const now=Date.parse('2026-12-17T09:00:00.000Z');
  const view=assess({rows:[{tenant:'demo',id:'K3',customer:'C9',resource:'R1',
    amount:500000,state:'open',planned:10,due:11,ticket:false}],
    pin:{captured_at:new Date(now).toISOString(),time_origin:'2026-12-17T00:00:00.000Z'},
    asOf:now,validUntil:now+3600000});
  view.version='snapshot-1';
  const sends=[],lookups=[];
  let desk,queue,mode='offline';
  function close() {
    queue?.close(); queue=null;
    desk?.close(); desk=null;
  }
  t.after(()=>{close();fs.rmSync(dir,{recursive:true,force:true});});
  function restart() {
    close();
    desk=new ConditionalDesk(path.join(dir,'desk.sqlite'),()=>view.version);
    queue=new ReviewQueue(path.join(dir,'queue.sqlite'),{
      clock:()=>now,read:async()=>view,isCurrent:v=>v===view.version,
      allow:(actor,role,tenant)=>actor===role && tenant==='demo',
      desk:{
        create(key,payload,version) {
          sends.push(key);
          desk.create(key,payload,version);
          throw Error('Timeout after commit');
        },
        async lookup(key) {
          lookups.push(key);
          if(mode==='offline') throw Error('Readback unavailable');
          if(mode==='absent') return null;
          const ticket=desk.lookup(key);
          if(mode==='amount') ticket.payload.exposureCents++;
          if(mode==='owner') ticket.payload.owner='Different owner';
          return ticket;
        }
      }
    });
  }
  restart();
  const {key,proposal}=await queue.propose('propose','C9');
  assert.equal(proposal.payload.exposureCents,500000);
  queue.review('approve',key,proposal.token,true);
  assert.equal(await queue.dispatch('dispatch',key),'UNKNOWN');
  restart();
  const ticket=desk.lookup(key);
  assert.deepEqual(ticket.payload,proposal.payload);
  const proof={tenant:'demo',customer:'C9',orderIds:['K3'],receipt:ticket.id,
    result:'completed',reference:'operator/confirmation-1',occurredAt:new Date(now).toISOString()};
  for(mode of ['offline','absent','amount','owner']) {
    assert.equal(await queue.reconcileAsync('verify',key),'UNKNOWN',mode);
    const snapshot=queue.snapshot();
    assert.match(snapshot.events.at(-1).detail,/Escalate for human review/);
    assert.equal(snapshot.actions[0].receipt,null);
    assert.throws(()=>queue.recordOutcome('outcome',key,proof),/Verified ticket required/);
    assert.equal(await queue.dispatch('dispatch',key),'UNKNOWN');
    assert.deepEqual(sends,[key]);
  }
  mode='healthy';
  assert.equal(await queue.reconcileAsync('verify',key),'VERIFIED');
  assert.deepEqual(lookups,Array(5).fill(key));
  assert.deepEqual(queue.snapshot().outcomes,[]);
  const outcome=queue.recordOutcome('outcome',key,proof);
  restart();
  assert.deepEqual(queue.recordOutcome('outcome',key,proof),outcome);
  assert.deepEqual(queue.snapshot().outcomes,[{key,actor:'outcome',...proof}]);
  assert.equal(await queue.dispatch('dispatch',key),'VERIFIED');
  assert.equal(desk.count(),1);
  assert.deepEqual(sends,[key]);
});
