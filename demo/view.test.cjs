const vm=require('node:vm'),fs=require('node:fs'),test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(__dirname+'/RKV-Ontology.html','utf8');
const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(v=>v[1]);
function boot(){
 const ids={};
 class Element{
   constructor(){this.children=[];this.value='';this.textContent='';this.hidden=false}
   setAttribute(k,v){this[k]=v}
   add(e){if(!this.children.length)this.value=e.value;this.children.push(e)}
 }
 for(const m of html.matchAll(/ id="([\w-]+)"([^>]*)>/g)){
  const el=ids[m[1]]=new Element();
  for(const a of m[2].matchAll(/(value|max|min)="(\d+)"/g))el[a[1]]=a[2];
 }
 ids.size.value='10000';ids.rank.value='byCount';
 const document={getElementById:id=>ids[id]};
 class Option{constructor(label,value){this.value=value;this.label=label}}
 const env=vm.createContext({document,Option});
 for(const code of scripts)vm.runInContext(code,env);
 return ids
}
test('built report boots, changes assumptions, paginates and verifies replay in a minimal DOM',()=>{
 const el=boot();
 assert.match(el.metrics.innerHTML,/77,705.60/);assert.match(el.result.innerHTML,/1,386.28/);
 assert.match(el.items.innerHTML,/K0006182/);assert.match(el.items.innerHTML,/C001505/);
 el.approve.onclick();assert.match(el.receipt.textContent,/25 created/);
 el.approve.onclick();assert.match(el.receipt.textContent,/0 created · 25 already present · 25 checked/);
 el.filter.value='selected';el.filter.onchange();el.next.onclick();assert.equal(el.shown.textContent,'9–16 of 25');el.prev.onclick();
 el.filter.value='existing';el.filter.onchange();assert.equal(el.shown.textContent,'1–8 of 59');
 el.recovery.value='0';el.recovery.onchange();assert.ok(el.approve.disabled);assert.equal(el.queue.textContent,'0 proposed tasks');
 assert.equal(el.receipt.textContent,'');el.reset.onclick();
 el.hours.value='0';el.hours.onchange();assert.ok(el.exportAll.disabled);assert.equal(el.shown.textContent,'0 customers');
 el.hours.value='999';el.hours.onchange();assert.equal(el.hours.value,'336');el.reset.onclick();
 el.size.value='250';el.size.onchange();assert.equal(el.shown.textContent,'1–8 of 15');
 for(const option of el.sector.children){
  el.sector.value=option.value;el.sector.onchange();assert.ok(el.heading.textContent.length>2);
  assert.doesNotMatch(el.result.innerHTML+el.metrics.innerHTML,/NaN|undefined/);
 }
});
test('airline and record-level exercises, ranking and strict deadline',()=>{
 const el=boot();el.realTab.onclick();assert.ok(el.sim.hidden);
 assert.match(el.leader.textContent,/American Airlines/);el.rank.value='byRate';el.rank.onchange();
 assert.match(el.leader.textContent,/PSA Airlines/);assert.match(el.flightStats.textContent,/7 above threshold  ·  1 exactly/);
 el.limit.value='239';el.limit.onchange();assert.match(el.flightStats.textContent,/8 above threshold/);
 el.limit.value='300';el.limit.onchange();assert.match(el.flights.innerHTML,/No flights/);
 el.simTab.onclick();assert.ok(el.public.hidden)
});
test('public record sample reconciles to the recorded facts',()=>{
 const {load,replay}=require('./records.cjs'),rows=load();
 assert.equal(rows.length,69);
 const result=replay(rows,240);assert.deepEqual([result.above,result.at,result.below],[7,1,61]);
 assert.equal(replay(rows,239).above,8);assert.throws(()=>replay(rows,NaN))
});
