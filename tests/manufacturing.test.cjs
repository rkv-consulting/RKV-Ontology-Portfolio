'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assess}=require('../adapters/manufacturing.cjs');
const row=Object.freeze({id:'M9',tenant:'demo',required:5,available:4,qualityHold:false,openCase:false});

test('unexpected fields never disappear silently, even in held lots',()=>{
  for(const extra of [{site:'plantA'},{reserved:4},{[Symbol('extra')]:true}]) {
    assert.throws(()=>assess([row,{...row,id:'M2',qualityHold:true,...extra}]),/unexpected/i);
  }
  assert.throws(()=>assess([Object.defineProperty({...row},'reserved',{value:2})]),/unexpected/i);
});

test('lot decisions at every stock boundary preserve order and follow the quality override',()=>{
  const batches=[];
  const expected=[];
  for(const openCase of [false,true]) for(const qualityHold of [false,true]) {
    const table=qualityHold ? ['HOLD/QUALITY','HOLD/QUALITY','HOLD/QUALITY'] :
      [openCase?'HOLD/OPEN_CASE':'REVIEW/SHORTAGE','CLEAR/SUFFICIENT','CLEAR/SUFFICIENT'];
    for(const [index,available] of [4,5,6].entries()){
      const id='lot'+batches.length;
      const [decision,reason]=table[index].split('/');
      batches.push(Object.freeze({...row,id,available,qualityHold,openCase}));
      expected.push({id,decision,reason});
    }
  }
  assert.deepEqual(assess(Object.freeze(batches)),expected);
});
