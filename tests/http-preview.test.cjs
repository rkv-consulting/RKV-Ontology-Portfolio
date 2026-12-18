'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {start}=require('../mock-feeds/tests/helpers.cjs');
const {controlFor,REPLAY,EARLY}=require('../lab/controls.cjs');
const {preview,assess}=require('../integrations/http/preview.cjs');
const {normalize,digest}=require('../integrations/http/pair.cjs');
const {loadWorld}=require('../mock-feeds/shared/dataset.cjs');
const expected={lateOrders:5,customers:['C8','C9','C7','C1'],exposedCents:209325,
  expired:5,simulatedTasks:['C9','C7']};
async function setup(t,side,scenario,failTimes,capturedAt=REPLAY) {
  const opts={scenario,failTimes,capturedAt};
  const orders=await start(t,'orders',side==='orders'?opts:{capturedAt});
  const support=await start(t,'support',side==='support'?opts:{capturedAt});
  return {orders,support,control:controlFor({capturedAt}),timeout:500,clock:()=>Date.parse(capturedAt)};
}
test('replay distinguishes five modeled misses from seven overdue orders and zero prevention tasks',async t=>{
  const args=await setup(t);
  const result=await preview(args);
  assert.deepEqual(result.historical,expected);
  assert.deepEqual(result.overdueOpen,['K1','K2','K3','K4','K5','K6','K7']);
  assert.deepEqual(result.forecast.cases.filter(c=>c.eligible),[]);
  for(const delta of [-1,3600001])
    await assert.rejects(preview({...args,clock:()=>args.clock()+delta}),/capture/);
});
test('explicit decision time, existing tickets, exact economics and a different resource',async t=>{
  const args=await setup(t,null,null,null,EARLY);
  const analyze=scenario=>preview({...args,scenario});
  const result=await analyze({});
  const eligible=r=>r.forecast.cases.filter(c=>c.eligible).map(c=>[c.customer,c.netCents]);
  assert.deepEqual(eligible(result),[['C9',653],['C7',120]]);
  assert.deepEqual(result.forecast.cases[2].orderIds,['K1','K5']);
  assert.match(result.forecast.cases[0].reason,/ticket/);
  assert.equal(result.forecast.cases[3].netCents,0);
  assert.deepEqual(eligible(await analyze({overrides:{recovery:40}})),[['C9',282]]);
  assert.deepEqual(eligible(await analyze({overrides:{capacity:0}})),[]);
  assert.deepEqual((await analyze({resource:'R2'})).forecast.cases[0].orderIds,['K9']);
  assert.deepEqual(eligible(await preview({...args,clock:()=>Date.parse(EARLY)+45*60000})),[]);
});
test('mixed deadlines require a person to split a customer group',()=>{
  const w=loadWorld({capturedAt:EARLY}),pin=controlFor({capturedAt:EARLY});
  const rows=normalize(pin,w.commitments,w.accounts);
  rows.find(r=>r.id==='K1').planned=9;
  const asOf=Date.parse(EARLY);
  const result=assess({rows,pin,asOf,validUntil:asOf+3600000});
  const group=result.forecast.cases.find(c=>c.customer==='C7');
  assert.equal(group.eligible,false);
  assert.match(group.reason,/Mixed deadlines/);
});
test('reject invalid business fields even when the source includes them in its checksum',()=>{
  for (const [field,value,error] of [['currency','EUR',/USD/],['amount_cents',-1,/USD/],
    ['updated_at','2027-01-01T00:00:00.000Z',/after capture/],
    ['status','held',/order state/],['planned_completion_at','2026-12-17T09:01:00.000Z',/Fractional/]]) {
    const w=loadWorld(),pin=controlFor();
    w.commitments[0][field]=value;
    pin.orders.digest=digest(w.commitments);
    assert.throws(()=>normalize(pin,w.commitments,w.accounts),error);
  }
});
for(const side of ['orders','support']){
  const failures={
    missing_record:/Incomplete feed/,substituted_record:/Unexpected or duplicate ID/,
    missing_final_page:/Incomplete feed/,duplicate_record:/Unexpected or duplicate ID/,
    unknown_customer:side==='orders'?/Missing account/:/Unexpected or duplicate ID/,
    stale:/Page mismatch snapshot_id/,snapshot_change:/Page mismatch snapshot_id/,
    repeated_cursor:/repeated cursor/,
    ...side==='orders'?{misassigned_customer:/Order content mismatch/}:{wrong_organization:/Wrong organization/}
  };
  for(const [scenario,reason] of Object.entries(failures)){
    test(side+' rejects '+scenario,async t=>{
      await assert.rejects(preview(await setup(t,side,scenario)),reason);
    });
  }
  for(const scenario of ['timeout','temporary_failure']){
    test(side+' retries '+scenario,async t=>{
      assert.deepEqual((await preview(await setup(t,side,scenario))).historical,expected);
    });
    test(side+' stops '+scenario,async t=>{
      await assert.rejects(preview(await setup(t,side,scenario,Infinity)),/Retry limit/);
    });
  }
}
