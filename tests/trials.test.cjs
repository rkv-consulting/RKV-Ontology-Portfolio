'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {trials,coverage}=require('../team/trials.cjs');
test('coverage distinguishes missing groups, failed runs, duplicates and stale evidence',()=>{
  const revision='a'.repeat(40),digest='b'.repeat(64);
  assert.equal(new Set(trials.map(t=>t.id)).size,240);
  const rows=trials.map(({id})=>({id,revision,input:digest,expected:digest,observed:digest,status:'PASS',safetyFailures:0}));
  assert.equal(coverage(rows.slice(0,228),revision).reached95,false);
  rows[0].status='FAIL';rows[0].safetyFailures=1;
  const summary=coverage(rows.filter((_,i)=>i%20!==19),revision);
  assert.equal(summary.reached95,true);
  assert.equal(summary.passed,227);
  assert.equal(summary.safetyFailures,1);
  assert.equal(coverage(rows,'c'.repeat(40)).completed,0);
  assert.throws(()=>coverage([...rows,rows[1]],revision),/one adjudicated/);
});
