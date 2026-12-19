'use strict';
const assert=require('node:assert/strict');
const {evidence,render}=require('../lab/shift.cjs');
const tenants=Array.from({length:500},(_,i)=>'demo-'+i);
const property=tenants.map((tenant,i)=>({tenant,id:'shared',unit:'UNIT-'+i+'-X',urgent:true,category:'heating'}));
const slots=tenants.map(tenant=>({tenant,id:'shared-slot',capacity:1}));
const visits=tenants.map((tenant,i)=>({tenant,id:'VISIT-'+i+'-X',slotId:'shared-slot',eligible:true,declined:false}));
for(const [i,tenant] of tenants.entries()){
  const input={tenant,scope:'demo',property:{requests:property},fieldService:{slots,requests:visits}};
  const actor={tenant,active:true,role:'supervisor'};
  const all=evidence(input,actor);
  assert.equal(all.groups.length,4);
  for(const [role,name,marker] of [
    ['field-dispatcher','fieldService','VISIT-'+i+'-X'],
    ['property-coordinator','property','UNIT-'+i+'-X']
  ]){
    const principal={...actor,role};
    const scoped=evidence(input,principal);
    assert.deepEqual(scoped.groups.map(g=>g.name),[name]);
    const markers=value=>[...new Set(value.match(/(?:UNIT|VISIT)-\d+-X/g))];
    assert.deepEqual(markers(JSON.stringify(scoped)),[marker]);
    assert.deepEqual(markers(decodeURIComponent(render(input,principal,0))),[marker]);
    assert.throws(()=>evidence(input,{...principal,active:false}),/denied/i);
  }
}
console.log('500 supervisor views, 1000 role views, 1000 rendered views and 1000 revocation denials passed.');
