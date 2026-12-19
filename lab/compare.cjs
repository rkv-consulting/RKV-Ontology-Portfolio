'use strict';
// Each single-run sample uses a new Node process and its own loopback services.
// Keep test data out of version control. Only the numerical summary is shared.
const {execFileSync}=require('node:child_process');
const {mkdtempSync,rmSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {EARLY}=require('./controls.cjs');
function run(file,...args) {
  return JSON.parse(execFileSync(process.execPath,[join(__dirname,file),...args],
    {timeout:180000,encoding:'utf8'}));
}
function median(values) {
  assert(values.length%2===1);
  return [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
}
const dir=mkdtempSync(join(tmpdir(),'rkv-compare-'));
const samples=[];
try {
  for(let i=0;i<3;i++) {
    const {keys,...old}=run('baseline.cjs','10000');
    const dest=join(dir,'pilot'+i);
    const current=run('pilot.cjs',dest,'10000');
    const report=JSON.parse(readFileSync(join(dest,'report.json'),'utf8'));
    assert.deepEqual(keys.sort(),report.actions.map(a=>a.key).sort());
    assert.deepEqual([old.lateOrders,old.exposedCents],[report.forecast.lateOrders,report.forecast.exposedCents]);
    assert.equal(current.receiptCount,old.posts);
    assert.equal(current.crashRecovered,true);
    assert.equal(report.destinationCount,old.posts);
    assert(current.requests<old.requests);
    samples.push({old,current});
  }
  const oldMs=median(samples.map(s=>s.old.elapsedMs)), currentMs=median(samples.map(s=>s.current.elapsedMs));
  const warmMs=median(samples.flatMap(s=>s.current.warmTimesMs));
  const coldMs=median(samples.map(s=>s.current.coldMs));
  console.log(JSON.stringify({
    node:process.version,platform:process.platform,arch:process.arch,seed:42,limit:100,capturedAt:EARLY,
    scope:'Three pairs of independent processes. Loopback HTTP, 10000 synthetic orders. Both paths include initial read, proposal, simulated approval, ticket writes and desk restart after a lost response. Dispatch time and source requests exclude verification, replay, restart checks and extra warm samples. Treatment includes multiple changes. This is not an isolated HTTP latency benchmark.',
    baseline:'Previous single-customer strategy on current mocks and queue. No snapshot cache. One initial read plus two full reads per customer.',
    check:'Identical selected action keys, late order count and exposed cents across strategies. Confirmed read-back for every action. Pilot also checks durable destination count, distinct receipts and duplicate replay.',
    medians:{oldMs,currentMs,coldMs,warmMs,dispatchSpeedup:+(oldMs/currentMs).toFixed(2)},samples
  },null,2));
} finally {rmSync(dir,{recursive:true,force:true});}
