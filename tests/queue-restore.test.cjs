'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {ConditionalDesk}=require('../lab/destination.cjs');
const {assess}=require('../integrations/http/preview.cjs');

for(const phase of ['before','after'])test('restore '+phase+' claim reconciles without another send',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-recovery-'));
  const now=Date.parse('2026-12-17T09:00:00.000Z');
  const view=assess({rows:[{tenant:'demo',id:'K3',customer:'C9',resource:'R1',
    amount:500000,state:'open',planned:10,due:11,ticket:false}],
    pin:{captured_at:new Date(now).toISOString(),time_origin:'2026-12-17T00:00:00.000Z'},
    asOf:now,validUntil:now+3600000});
  view.version='snapshot-1';
  const file=path.join(dir,'queue.sqlite'),copy=path.join(dir,'restore.sqlite');
  const desk=new ConditionalDesk(path.join(dir,'desk.sqlite'),()=>view.version);
  let queue,sends=0,reads=0,offline=true;
  t.after(()=>{queue?.close();desk.close();fs.rmSync(dir,{recursive:true,force:true});});
  const options={clock:()=>now,read:async()=>view,isCurrent:v=>v===view.version,
    allow:(actor,role,tenant)=>actor===role && tenant==='demo',
    desk:{
      create(key,payload,version){
        sends++;
        if(phase==='after'&&sends===1)fs.copyFileSync(file,copy);
        return desk.create(key,payload,version);
      },
      lookup(key){reads++;if(offline)throw Error('Unavailable');return desk.lookup(key);}
    }};
  queue=new ReviewQueue(file,options);
  const {key,proposal}=await queue.propose('propose','C9');
  queue.review('approve',key,proposal.token,true);
  if(phase==='before'){queue.close();fs.copyFileSync(file,copy);queue=new ReviewQueue(file,options);}
  await queue.dispatch('dispatch',key);
  const receipt=desk.lookup(key).id;
  queue.close();queue=null;
  const deniedCopy=path.join(dir,'denied.sqlite');
  fs.copyFileSync(copy,deniedCopy);
  const start=performance.now();
  queue=new ReviewQueue(copy,{...options,restoreActor:'verify'});
  const dispatch=()=>queue.dispatch('dispatch',key);
  const denied=await dispatch().then(()=>false,e=>e.message==='Recovery copy is readback only');
  console.log({phase,sends,tickets:desk.count(),reads});
  assert.equal(sends,1,'restore sent a second create');
  assert.equal(await queue.reconcileAsync('verify',key),'UNKNOWN');
  offline=false;
  options.desk.lookup=key=>{reads++;return {...desk.lookup(key),payload:{}};};
  assert.equal(await queue.reconcileAsync('verify',key),'UNKNOWN');
  options.desk.lookup=key=>{reads++;return desk.lookup(key);};
  queue.close();queue=new ReviewQueue(copy,options);
  await assert.rejects(dispatch(),/readback only/);
  await assert.rejects(queue.propose('propose','C9'),/readback only/);
  assert.equal(denied,true);
  offline=false;
  assert.equal(await queue.reconcileAsync('verify',key),'VERIFIED');
  assert.equal(queue.snapshot().actions[0].receipt,receipt);
  assert.equal(desk.count(),1);assert.equal(sends,1);assert.equal(reads,3);
  console.log({phase,recoveryMs:performance.now()-start,lostTickets:desk.count()-queue.snapshot().actions.filter(a=>a.receipt===receipt).length});
  queue.close();queue=null;
  assert.throws(()=>new ReviewQueue(deniedCopy,{...options,restoreActor:'dispatch'}),/Permission denied/);
  queue=new ReviewQueue(deniedCopy,options);
  assert.equal(queue.snapshot().actions[0].state,phase==='before'?'QUEUED':'DISPATCHING');
});
