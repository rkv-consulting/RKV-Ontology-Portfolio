'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {runPilot}=require('../rehearsal/commerce/reconcile.cjs');
const {makePair}=require('../postgres/commerce-recovery.cjs');
const {exportPair,versionFor}=require('../postgres/export.cjs');

test('250 commerce orders survive acknowledgment loss and the dated ownership correction',async()=>{
  const pilot=await runPilot();
  assert.equal(pilot.credit,0);
  const versions=new Set();
  for (const name of ['current','later']) {
    const result=pilot[name];
    const pair=makePair(name,result,Date.now());
    versions.add(versionFor(pair));
    assert.match(exportPair(pair),/INSERT INTO rkv.commitment/);
    assert.equal(result.exit,73);
    assert.equal(new Set(result.attempts).size,21);
    assert.equal(result.attempts.length,21);
    const trace=result.trace;
    assert.equal(new Set(trace.map(r=>r.id)).size,250);
    assert.equal(trace.reduce((sum,r)=>sum+r.cents,0),7535375);
    const reversed=trace.filter(r=>r.units>0);
    assert.equal(reversed.length,49);
    const linked=reversed.filter(r=>r.receipt);
    assert.equal(linked.length,40);
    assert.equal(new Set(linked.map(r=>r.receipt)).size,18);
    assert.equal(reversed.filter(r=>r.ticket&&!r.receipt).length,9);
    const duplicate=structuredClone(pair);
    duplicate.rows[249]=duplicate.rows[0];
    assert.throws(()=>exportPair(duplicate),/duplicate order/);
    const missing=structuredClone(pair);
    missing.rows.pop();
    assert.throws(()=>exportPair(missing),/Order count mismatch/);
  }
  assert.equal(versions.size,2);
});
