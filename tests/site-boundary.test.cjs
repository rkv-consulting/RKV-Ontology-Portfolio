'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const f = require('../examples/visits/case.json');
const {ReviewQueue} = require('../lab/queue.cjs');
const {assessSiteVisits} = require('../adapters/site-visits.cjs');

// Reuse technician, customer and visit IDs across sites deliberately.
// Each site has its own ticket state and amount. Even a fully loaded region
// must not consume another site's capacity.
function distribution(size) {
  const sites = Array.from({length:size}, (_,i)=>({
    tenant:'demo',siteId:'S'+i,region:i%2?'west':'east',owner:'lead'+i,
    timeZone:i%2?'America/Phoenix':'America/New_York',resources:['TECH1'],capacity:i%3
  }));
  const visits = sites.flatMap(({siteId},i)=>Array.from({length:20},(_,j)=>({
    ...f.input.visits[0], siteId, visitId:'V'+j, customerId:'C'+j,
    ticketOpen:j===(i%20), amountCents:100000+100*i+j
  })));
  return {tenant:'demo',origin:f.input.origin,asOf:f.assessment.asOf,validUntil:f.assessment.validUntil,
    incident:'shift',resource:'TECH1',hours:4,sites,visits};
}
for (const size of [1, 5, 50]) test('independent totals and ranking across '+size+' sites',()=>{
  const batch=distribution(size);
  for(const [i,{siteId,region,capacity}] of batch.sites.entries()) {
    const {assessment:{forecast}}=assessSiteVisits({...batch,siteId,region});
    assert.equal(forecast.lateOrders,20);
    assert.equal(forecast.exposedCents,20*(100000+100*i)+190);
    const expected=[19,18,17].filter(j=>j!==i%20).slice(0,capacity).map(j=>'C'+j);
    assert.deepEqual(forecast.cases.filter(c=>c.eligible).map(c=>c.customer),expected);
  }
});
test('a scoped forecast cannot enter the unscoped write queue',async t=>{
  const batch=distribution(2);
  const {assessment}=assessSiteVisits({...batch,siteId:'S1',region:'west'});
  assert(assessment.forecast.cases.some(c=>c.eligible));
  // A future capture adapter might supply this. Do not depend on a missing
  // timestamp to prevent a cross-site write.
  assessment.context.pin.captured_at=new Date(batch.asOf).toISOString();
  const queue=new ReviewQueue(':memory:',{read:async()=>assessment,clock:()=>batch.asOf,
    allow:()=>true,desk:{create:()=>assert.fail('Unexpected write')}});
  t.after(()=>queue.close());
  await assert.rejects(queue.propose('planner','C19'),/site.*read.only/i);
  assert.equal(queue.snapshot().actions.length,0);
});
