'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {trace,reference,verify,batch}=require('../lab/slot-calibration.cjs');
const {buildQueues}=require('../lab/work-queues.cjs');
test('one remaining place goes to the first eligible, willing caller',()=>{
  const rows=[[false,true],[false,false],[true,false],[true,false]].map(([eligible,declined],i)=>
    ({id:'V'+i,slotId:'S0',tenant:'demo-calibration',eligible,declined}));
  assert.deepEqual(reference(rows,1).items.map(i=>i.reason),
    ['DECLINED','INELIGIBLE','CAPACITY_AVAILABLE','SLOT_FULL']);
  assert.equal(verify(rows,1,buildQueues).waiting,1);
  assert.equal(verify(rows,0,buildQueues).waiting,2);
});
test('a wrong recipient fails even when counts and stock agree',()=>{
  assert.throws(()=>verify(trace(7001),20,input=>{
    const result=structuredClone(buildQueues(input));
    const items=result.queues.fieldService.items;
    const a=items.find(r=>r.decision==='WAITLIST');
    const b=items.find(r=>r.slotId===a.slotId && r.decision==='BOOKED');
    [a.id,b.id]=[b.id,a.id];
    return result;
  }),{code:'ERR_ASSERTION'});
});
test('paired demand is reproducible and extra capacity never increases waiting',()=>{
  const first=batch();
  assert.deepEqual(batch(),first);
  assert.equal(new Set(first.days.map(d=>d.trace)).size,30);
  for(const {scarce,normal} of first.days) {
    assert(scarce.waiting>=normal.waiting);
    assert.equal(scarce.booked+scarce.waiting,normal.booked+normal.waiting);
    assert.equal(scarce.expected,scarce.observed);
    assert.equal(normal.expected,normal.observed);
  }
});

// Exact expected overflow from binomial marginal counts. Linearity of
// expectation does not require independent counts between slots.
function overflow(weights,cap) {
  return weights.reduce((total,w)=>{
    const p=w*0.9*0.9;
    let mass=(1-p)**250;
    for(let k=1;k<=250;k++) {
      mass*=(251-k)*p/(k*(1-p));
      total+=mass*Math.max(0,k-cap);
    }
    return total;
  },0);
}
test('fixed seeded mean effects agree with analytical overflow within two callers per day',()=>{
  for(const [profile,weights] of [['uniform',Array(5).fill(.2)],['concentrated',[.5,.125,.125,.125,.125]]]) {
    const expected=overflow(weights,30)-overflow(weights,40);
    const result=batch(profile);
    assert(Math.abs(result.meanExtraWaiting-expected)<2);
  }
});
