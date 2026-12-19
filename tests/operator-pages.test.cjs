'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {operatorEvidence,renderOperatorPage}=require('../lab/operator-pages.cjs');
const {PropertyHandoff}=require('../lab/property-handoff.cjs');
const tenant='demo-north',at=Date.parse('2026-11-01T06:29:00Z'),zone='America/New_York';
const who={tenant,active:true,role:'supervisor',portfolios:['north']};
const page=requests=>({scope:'demo',tenant,property:{requests}});
const requests=n=>Array.from({length:n},(_,i)=>({tenant,id:'P'+i,unit:'U'+i,category:'heating',urgent:i===n-1}));
const extract=html=>JSON.parse(decodeURIComponent(html.match(/href="data:application\/json;charset=utf-8,([^"]+)"/)[1]));
test('urgent item 501 crosses the input boundary and ranks first, all IDs exported once',()=>{
 const list=requests(501),pages=[page(list.slice(0,500)),page(list.slice(500))];
 const assignment={tenant,domain:'property',id:'P500',owner:'Jules',observedAt:at-1000,dueAt:at+60000};
 const opts={at,zone,assignments:[assignment],pageSize:250};
 const view=renderOperatorPage(pages,who,opts);assert.match(view,/Jules · Due .*1:30:00.*(EST|GMT-5)/);
 const items=[extract(view),...[2,3].map(p=>extract(renderOperatorPage(pages,who,{...opts,page:p})))].flatMap(x=>x.items);
 assert.equal(items[0].decision,'URGENT');assert.equal(items[0].id,'P500');
 assert.equal(items.length,501);assert.deepEqual(new Set(items.map(r=>r.id)),new Set(list.map(r=>r.id)));
 assert.equal(items[1].owner,null);assert.equal(items[1].dueAt,null);
 assert.throws(()=>operatorEvidence(pages,who,{...opts,page:4}),/out of range/);
});
test('rejected batch warning reaches scoped supervisor only, remains until disposition',()=>{
 const db=new PropertyHandoff(':memory:',{clock:()=>at,portfolios:{north:{supervisor:'Duty'}}});
 const env={tenant:'demo',portfolio:'north',eventId:'Event99',observedAt:at-1000,version:1};
 const row={tenant:'demo',id:'S1',priority:'emergency',minutesToDue:10,accessConfirmed:false,openCase:false};
 const html=p=>renderOperatorPage([page([])],p,{at,zone,warnings:db.warnings('north').map(w=>({...w,tenant}))});
 try{
  assert.equal(db.ingest(env,[row]).status,'REJECTED');
  assert.match(html(who),/URGENT.*Event99.*UNVERIFIED_EMERGENCY.*Duty.*Due Immediate/);
  assert.equal(extract(html(who)).items[0].detail.entryPermitted,false);
  for(const p of [{...who,role:'property-coordinator'},{...who,portfolios:['south']}])assert.doesNotMatch(html(p),/Event99/);
  db.ingest({...env,version:2},[{...row,etaMinutes:1}]);assert.equal(extract(html(who)).total,1);
  db.dispose('north','Event99','Duty','reviewed');assert.equal(extract(html(who)).total,0);
 }finally{db.close()}
});
test('conflicting assignments are blocked, foreign role and tenant excluded, no inferred access',()=>{
 const pages=[page(requests(1))],a={tenant,domain:'property',id:'P0',owner:'Bill',observedAt:at,dueAt:at+1000};
 assert.throws(()=>operatorEvidence(pages,who,{at,assignments:[a,{...a,owner:'Lee'}]}),/Ambiguous/);
 assert.throws(()=>operatorEvidence(pages,{...who,active:false},{at}),/Access denied/);
 assert.throws(()=>operatorEvidence(pages,who,{at,assignments:[{...a,observedAt:at+20}]}),/Invalid assignment/);
 const v=operatorEvidence(pages,who,{at,assignments:[a,{...a,tenant:'demo-foreign',owner:'Other'}]});
 assert.equal(v.items[0].owner,'Bill');assert.equal(v.items[0].detail.access,'NOT_INFERRED');
});
test('the final urgent record of a 100,000-row queue appears on page one',()=>{
 const list=requests(100000),pages=Array.from({length:200},(_,i)=>page(list.slice(500*i,500*i+500)));
 const v=extract(renderOperatorPage(pages,who,{at,zone}));
 assert.equal(v.total,100000);assert.equal(v.pageCount,1000);assert.equal(v.items.length,100);
 assert.equal(v.items[0].id,'P99999');assert.equal(v.items[0].decision,'URGENT');
});
