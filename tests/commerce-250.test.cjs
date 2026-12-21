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
    const pair=makePair(name,result,Math.max(result.clock.orders,result.clock.accounts));
    versions.add(versionFor(pair));
    assert.match(exportPair(pair),/INSERT INTO rkv.commitment/);
    assert.equal(result.exit,73); // injected exit after the last internal create, before acknowledgment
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

test('pilot rejects inconsistent source membership, quantities and ledger classifications',()=>{
  const {prepare}=require('../rehearsal/commerce/reconcile.cjs');
  const input=Object.fromEntries(['orders','accounts','bindings','manifest','lines','details']
    .map(k=>[k,require('../rehearsal/input-v1/'+k+'.json')]));
  const reference=require('../rehearsal/ledger.json').currentSource;
  const check=(f,r)=>prepare({...f,...f.details,pins:require('../rehearsal/input-v1/hashes.json')},r,'PilotCurrent');
  check(input,reference);
  for(const mutate of [
    f=>f.manifest.commitments.pop(), f=>f.manifest.accounts.push('C100'),
    f=>f.bindings.push({...f.bindings[0],from:1,to:2}),
    f=>{f.lines[0].lines[0].reversedQty=-1;},
    ...[3,4,5,7].map(i=>(f,r)=>{r.customerAggregates[0][i]=null;})
  ]) {
    const f=structuredClone(input),r=structuredClone(reference);
    mutate(f,r);
    assert.throws(()=>check(f,r),assert.AssertionError);
  }
});

test('publication after claim prevents receiver creation and retry',async t=>{
  const fs=require('node:fs');
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'pilot-fence-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  await require('../rehearsal/commerce/reconcile.cjs').checkReceiverFence(dir);
});

test('effective dates and partial multi-line coverage are checked independently of fixture counts',()=>{
  const bindings=structuredClone(require('../rehearsal/input-later-v1/bindings.json'));
  const {registry}=require('../lab/ownership.cjs');
  const [first,last]=bindings.filter(b=>b.id==='S0R0').sort((a,b)=>a.from-b.from);
  assert.equal(first.to,last.from);
  assert.equal(registry(bindings)(last.from).links.get('S0R0'),last.customer);
  first.to++;
  assert.equal(bindings.length,251);
  assert.throws(()=>registry(bindings),/Ambiguous owner history/);
  const {buildPagedQueues}=require('../lab/work-queues.cjs');
  const lines=[['A',5,3,0],['B',9,6,2],['C',4,4,0],['D',3,1,2]].map(([lineId,qty,coveredQty,reversedQty])=>({lineId,qty,coveredQty,reversedQty}));
  const orders=[{id:'S0R0',tenant:'demo-rkv',lines}];
  const q=buildPagedQueues([{scope:'demo',tenant:'demo-rkv',commerce:{orders}}]).queues.commerce;
  assert.deepEqual(q.items.map(r=>[r.lineId,r.reason,r.uncoveredQty]),[
   ['A','UNCOVERED',2],['B','REVERSED_UNCOVERED',5],['C','COVERED',undefined],['D','REVERSAL_EXCEEDS_COVERAGE',undefined]]);
});
