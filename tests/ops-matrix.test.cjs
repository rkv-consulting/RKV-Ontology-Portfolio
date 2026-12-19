'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sample}=require('../lab/ops-matrix.cjs');
const maintenance=require('../adapters/maintenance.cjs');
const manufacturing=require('../adapters/manufacturing.cjs');

test('scoped operating rules withstand an incident surge over two batches',()=>{
  const visits=sample('maintenance',10000);
  const lots=sample('manufacturing',10000);
  assert.deepEqual(visits.reasons,{LATE:7500,EMERGENCY:500,OPEN_CASE:500,ACCESS:500,ON_TIME:1000});
  assert.deepEqual(lots.reasons,{SHORTAGE:7500,QUALITY:1000,SUFFICIENT:1000,OPEN_CASE:500});
  for(const result of [visits,lots]) {
    assert.equal(result.batches,2);
    assert.equal(result.verifiedRows,10000);
    assert(result.totalMs>=result.assessMs && result.assessMs>=0);
    assert(result.peakRSSMiB>0);
  }
});

test('an uneven tail must return all labels in source order',()=>{
  assert.equal(sample('maintenance',250).reasons.LATE,188);
  assert.equal(sample('manufacturing',250).reasons.SHORTAGE,188);
  assert.throws(()=>sample('maintenance',250,rows=>maintenance.assess(rows).reverse()),/mismatch at K0/);
  assert.throws(()=>sample('manufacturing',250,rows=>manufacturing.assess(rows).slice(1)),/Wrong output count/);
});

test('equal counts cannot hide a quality override or a suppressed emergency',()=>{
  assert.throws(()=>sample('manufacturing',250,rows=>manufacturing.assess(
    rows.map(row=>({...row,qualityHold:false})))),/manufacturing mismatch/);
  assert.throws(()=>sample('maintenance',250,rows=>maintenance.assess(
    rows.map(row=>({...row,priority:'routine'})))),/maintenance mismatch/);
});

test('a single bad reason on the first key of the second batch fails the entire sample',()=>{
  assert.throws(()=>sample('maintenance',10000,rows=>{
    const outputs=maintenance.assess(rows);
    if(outputs[0].id==='K5000') outputs[0].reason='OPEN_CASE';
    return outputs;
  }),/mismatch at K5000/);
});

test('benchmark accepts only known domains and bounded sizes',()=>{
  assert.throws(()=>sample('constructor',250),/Unknown trial/);
  assert.throws(()=>sample('maintenance',10000000),/Unknown trial/);
});
