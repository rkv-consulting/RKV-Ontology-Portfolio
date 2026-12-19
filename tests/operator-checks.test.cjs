'use strict';
// Advisory, offline output checks. These do not observe a participant.
const test=require('node:test');
const assert=require('node:assert/strict');
const {sample,render,renderSession,evidence}=require('../lab/shift.cjs');
const actor=role=>({tenant:'demo-north',role,active:true});
const instant=Date.parse('2026-12-18T14:00:00Z');
const exported=html=>JSON.parse(decodeURIComponent(html.match(/href="data:application\/json;charset=utf-8,([^"]+)"/)[1]));
const rows=[
 ['commerce-case-analyst','commerce',[['K3','ACTION','REVERSED_UNCOVERED']],/fulfillment/],
 ['field-dispatcher','fieldService',[['V1','BOOKED','CAPACITY_AVAILABLE'],['V2','WAITLIST','SLOT_FULL']],/dispatch/],
 ['property-coordinator','property',[['P7','URGENT','REPORTED_URGENT']],/Confirm access separately/],
 ['quality-planner','manufacturing',[['M2','HOLD','QUALITY_HOLD']],/quality and planning/]
];
for(const [role,name,expected,route] of rows)test('role page and export agree on visible decisions for '+name,()=>{
 const input=sample(),p=actor(role),html=render(input,p,instant),data=exported(html);
 assert.equal(data.groups.length,1);
 const [g]=data.groups;assert.equal(g.name,name);assert.equal(g.role,role);
 assert.deepEqual(g.items.map(r=>[r.id??r.orderId,r.decision,r.reason]),expected);
 assert.match(g.handoff,route);assert.match(html,route);
 assert.equal(html.match(/<summary>/g).length,expected.length);
 assert.match(html,/Read-only forecasts/);
 assert.doesNotMatch(html,/crossTenant|excluded/);
 for(const [key,decision] of expected){assert(html.includes('<b>'+key+'</b>'));assert(html.includes('<strong>'+decision+'</strong>'))}
 if(name==='property')assert.equal(g.items[0].access,'NOT_INFERRED');
 if(name==='commerce')assert.equal(g.items[0].uncoveredQty,2);
});
test('anonymous intake alert is visible once to the supervisor only',()=>{
 const x=sample();x.property.requests.push({id:'NoScope',unit:'RestrictedUnit',urgent:true});
 const page=render(x,actor('supervisor'),instant),g=exported(page).groups;
 assert.equal(g.length,4);assert.doesNotMatch(page,/NoScope|RestrictedUnit/);
 const intake=g.flatMap(r=>r.items).filter(r=>r.reason==='UNSCOPED_INTAKE');
 assert.deepEqual(intake,[{decision:'URGENT',reason:'UNSCOPED_INTAKE',access:'NOT_INFERRED'}]);
 assert.equal(evidence(x,actor('property-coordinator')).groups[0].items.length,1);
});
test('same IDs in a different tenant leave the local page and export unchanged',()=>{
 const x=sample(),p=actor('supervisor'),before=render(x,p,instant);
 for(const name of ['property','fieldService','commerce','manufacturing']){
  for(const list of Object.values(x[name]))list.push(...list.map(r=>({...r,tenant:'demo-south'})));
 }
 assert.equal(render(x,p,instant),before);
});
test('inactive, unassigned and mismatched operators do not receive a shift on render',()=>{
 for(const p of [{...actor('supervisor'),active:false},actor('not-assigned'),{...actor('supervisor'),tenant:'demo-east'}]){
  for(const fn of [render,renderSession])assert.throws(()=>fn(sample(),p,instant),/Access denied/);
 }
});
test('the repeated New York 1:30 shift time distinguishes daylight and standard time',()=>{
 const show=t=>render(sample(),actor('supervisor'),Date.parse(t),'America/New_York').match(/<header>.*?<span>([^<]+)<\/span>/)[1];
 const a=show('2026-11-01T05:30:00Z'),b=show('2026-11-01T06:30:00Z');
 assert.match(a,/1:30:00.*(EDT|GMT-4)/);assert.match(b,/1:30:00.*(EST|GMT-5)/);
});
test('static markup provides disclosure controls and scoped JSON, including the final urgent row',()=>{
 const x=sample(),p=actor('property-coordinator');
 x.property.requests=Array.from({length:500},(_,i)=>({tenant:x.tenant,unit:'U'+i,id:'P'+i,category:'heating',urgent:i===499}));
 const html=render(x,p,instant);assert.equal(html.match(/<details><summary>/g).length,500);
 assert.match(html,/summary:focus-visible/);assert.match(html,/a:focus-visible/);
 assert.match(html,/<b>P499<\/b> reported urgent<strong>URGENT<\/strong>/);
 assert.equal(exported(html).groups[0].items.at(-1).decision,'URGENT');
});
test('role handoff output keeps shortages and hold precedence distinct',()=>{
 const x=sample(),m=x.manufacturing;
 m.lots.push({id:'Lot10',sku:'B',quality:'pass',onHand:3,tenant:x.tenant});
 m.inventory.push({tenant:x.tenant,sku:'B',onHand:4});
 m.reservations.push(...[4,1].map((qty,i)=>({id:'Qty'+i,tenant:x.tenant,sku:'B',lotId:'Lot10',qty})));
 const html=render(x,actor('quality-planner'),instant);
 const items=exported(html).groups[0].items;
 assert.deepEqual(items.map(i=>[i.decision,i.reason,i.shortQty]),[['HOLD','QUALITY_HOLD',undefined],['SHORT','INSUFFICIENT_INVENTORY',1],['HOLD','EARLIER_SHORTAGE',undefined]]);
 assert.match(html,/shortQty = 1/);
});
