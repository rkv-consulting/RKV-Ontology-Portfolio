'use strict';
// Finite one-day booking window. All slots begin empty. No live clock or IO.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tenant='demo-calibration';

// Key each draw separately so paired policies always see the same requests.
function trace(seed,profile='uniform') {
  assert(['uniform','concentrated'].includes(profile));
  return Array.from({length:250},(_,index)=>{
    const bytes=createHash('sha256').update('booking-v1/'+seed+'/'+index).digest();
    const draw=i=>bytes.readUInt32LE(i*4)/2**32;
    const minute=draw(0)<0.6 ? 120+Math.floor(draw(1)*60) : Math.floor(draw(1)*480);
    const choice=draw(2);
    // Sensitivity case concentrates half of all requests in the first slot.
    const slot=profile==='uniform' ? Math.floor(choice*5) :
      choice<0.5 ? 0 : 1+Math.floor((choice-0.5)*8);
    return {minute,index,id:'V'+index,tenant,slotId:'S'+slot,
      eligible:draw(3)<0.9,declined:draw(4)<0.1};
  }).sort((a,b)=>a.minute-b.minute || a.index-b.index);
}

// Reference ledger uses ranks in each independent slot, not a mutable allocator.
function reference(events,capacity) {
  const ranks=new Map();
  const slots=Array.from({length:5},(_,i)=>{
    const slotId='S'+i;
    const demand=events.filter(e=>e.slotId===slotId && e.eligible && !e.declined);
    demand.forEach((e,i)=>ranks.set(e.id,i+1));
    const booked=Math.min(capacity,demand.length);
    return {slotId,capacity,booked,remaining:capacity-booked};
  });
  const items=events.map(({id,slotId,declined,eligible})=>{
    const [decision,reason]=declined ? ['CLOSED','DECLINED'] :
      !eligible ? ['CLOSED','INELIGIBLE'] :
      ranks.get(id)<=capacity ? ['BOOKED','CAPACITY_AVAILABLE'] : ['WAITLIST','SLOT_FULL'];
    return {id,slotId,decision,reason};
  });
  return {items,slots};
}

function verify(events,capacity,build) {
  const expected=reference(events,capacity);
  const requests=events.map(({index,minute,...r})=>r);
  const slots=expected.slots.map(({slotId})=>({id:slotId,tenant,capacity}));
  const input={tenant,scope:'demo',fieldService:{slots,requests}};
  const inputHash=hash(input);
  const {items,slots:actualSlots}=build(input).queues.fieldService;
  const actual={items,slots:actualSlots};
  assert.equal(hash(input),inputHash,'mutated demand');
  assert.deepEqual(actual,expected);
  return {capacity,inputHash,expected:hash(expected),observed:hash(actual),
    waiting:items.filter(r=>r.decision==='WAITLIST').length,
    booked:items.filter(r=>r.decision==='BOOKED').length};
}

function batch(profile='uniform') {
  const {buildQueues}=require('./work-queues.cjs');
  const days=Array.from({length:30},(_,i)=>{
    const seed=7001+i,events=trace(seed,profile);
    return {seed,trace:hash(events),scarce:verify(events,30,buildQueues),normal:verify(events,40,buildQueues)};
  });
  const delta=days.map(d=>d.scarce.waiting-d.normal.waiting);
  const mean=delta.reduce((a,b)=>a+b,0)/days.length;
  const variance=delta.reduce((n,x)=>n+(x-mean)**2,0)/(days.length-1);
  // Two-sided 95% paired t interval, fixed 30 days and 29 degrees of freedom.
  const width=2.04523*Math.sqrt(variance/days.length);
  return {experiment:'booking-v1',profile,days,meanExtraWaiting:mean,interval95:[mean-width,mean+width]};
}
module.exports={trace,reference,verify,batch};
if(require.main===module) console.log(JSON.stringify([batch(),batch('concentrated')],null,2));
