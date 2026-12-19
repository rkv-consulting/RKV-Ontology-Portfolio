'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {ReviewQueue}=require('../lab/queue.cjs');
const {buildPagedQueues}=require('../lab/work-queues.cjs');
const {ConditionalDesk}=require('../lab/destination.cjs');
test('two conflicting receipt claims suspend earlier credit and prevent repeat sends',async()=>{
 const desk=new ConditionalDesk(':memory:',()=> 'R1');
 const now=Date.parse('2026-01-05T09:00:00Z');
 const view={context:{tenant:'demo',incident:'Dual',owner:'Desk',version:'review-v2',pin:{captured_at:new Date(now).toISOString()}},version:'R1',fingerprint:'D',forecast:{cases:['C1','C2'].map(customer=>({customer,eligible:true,orderIds:['O'+customer],exposureCents:1200,cutoff:now+60000}))}};
 let sends=0;
 const q=new ReviewQueue(':memory:',{clock:()=>now,read:()=>view,isCurrent:v=>v==='R1',allow:(actor,role,scope)=>scope==='demo'&&actor===role,
 desk:{create:(...a)=>{sends++;return desk.create(...a)},lookup:key=>({...desk.lookup(key),id:'SD-1'})}});
 try{
  const rows=await q.proposeBatch('propose',['C1','C2']);
  for(const r of rows)q.review('approve',r.key,r.proposal.token,true);
  await q.dispatchBatch('dispatch',rows.map(r=>r.key));
  const proof=i=>({tenant:'demo',customer:'C'+i,receipt:'SD-1',orderIds:['OC'+i],result:'completed',reference:'Proof'+i,occurredAt:new Date(now).toISOString()});
  assert.equal(q.reconcile('verify',rows[0].key),'VERIFIED');q.recordOutcome('outcome',rows[0].key,proof(1));
  assert.equal(q.reconcile('verify',rows[1].key),'UNKNOWN');
  assert.equal(q.snapshot().outcomes.length,0);assert.equal(q.snapshot().disputedOutcomes.length,1);
  assert.deepEqual(q.handoff('verify').map(r=>[r.state,r.resend]),[['DISPUTED',false],['DISPUTED',false]]);
  assert.throws(()=>q.recordOutcome('outcome',rows[1].key,proof(2)),/disputed/);
  await q.dispatchBatch('dispatch',rows.map(r=>r.key));assert.equal(sends,2);assert.equal(desk.count(),2);
 }finally{q.close();desk.close()}
});
test('foreign shift cannot consume stock, change slot capacity, hide urgent work or affect commerce decisions',()=>{
 const tenant='demo-a',page=t=>({tenant,scope:'demo',property:{requests:[{tenant:t,id:'P',unit:'A',urgent:true,category:'heating'}]},fieldService:{slots:[{id:'S',tenant:t,capacity:1}],requests:[{id:'V',tenant:t,slotId:'S',eligible:true,declined:false}]},commerce:{orders:[{id:'O',tenant:t,lines:[{lineId:'A',qty:1,coveredQty:0,reversedQty:0}]}]},manufacturing:{inventory:[{tenant:t,sku:'S',onHand:1}],lots:[{tenant:t,id:'L',sku:'S',quality:'pass',onHand:1}],reservations:[{tenant:t,id:'R',lotId:'L',sku:'S',qty:1}]}});
 const baseline=buildPagedQueues([page(tenant)]).queues,combined=buildPagedQueues([page('demo-b'),page(tenant)]).queues;
 for(const k of Object.keys(baseline)){assert(combined[k].excluded.crossTenant>0);assert.deepEqual({...combined[k],excluded:baseline[k].excluded},baseline[k])}
 assert.equal(combined.property.items[0].decision,'URGENT');assert.equal(combined.fieldService.slots[0].booked,1);assert.equal(combined.manufacturing.inventory[0].reserved,1)
});
