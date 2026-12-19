'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {PropertyHandoff}=require('./lab/property-handoff.cjs');
const {ShiftCapacity}=require('./lab/shift-capacity.cjs');
const {LotReservations}=require('./lab/lot-reservations.cjs');
const {assessOrders,checkReview}=require('./lab/order-ownership.cjs');
// Follow one selected item per frozen case with a separately scoped work-order fixture.
// This is a development probe, never authority for a site-level dispatch.
module.exports=function checkHandoff(dir,meta){
 const {t,focus:id}=meta, s=t.seed, tenant='demo',file=path.join(dir,'operations.sqlite');
 const change=t.scenario==='owner-change', low=t.scenario==='shortage', conflict=t.scenario==='partial-conflict';
 const site=id.split('R')[0], now=Date.parse('2026-01-05T09:00:00Z')+s*1000;
 if(t.domain==='commerce'){
  const amount=low?30000:30000+s,one='C'+s,two='N'+s;
  const row={tenant,id,customer:one,resource:'R1',planned:12,due:13,state:'open',amount};
  const binding={tenant,id,customer:one,from:0,to:now+1,revision:'v1'};
  const f={orders:[row],accounts:[one,two].map(customer=>({tenant,customer,ticket:false})),manifest:{tenant,commitments:[id],accounts:[one,two]},bindings:[binding],at:now};
  const a=assessOrders(f);assert.equal(a.exposedCents,amount);assert.equal(a.reviews.length,low?0:1);
  if(low){assert.equal(a.holds[0].reason,'INSUFFICIENT_BENEFIT');return 'BREAK_EVEN_HOLD'}
  assert.equal(checkReview(f,a,one).orderIds[0],id);
  if(conflict||change){
   row.customer=two;assert.equal(assessOrders(f).status,'QUARANTINED');
   assert.throws(()=>checkReview(f,a,one),/Stale/);
   if(conflict)return 'QUARANTINED';
   f.at=now+1;f.bindings.push({...binding,from:now+1,to:now+1000,customer:two,revision:'v2'});
   const b=assessOrders(f);assert.equal(checkReview(f,b,two).exposureCents,amount);
   assert.throws(()=>checkReview(f,a,one),/Stale/);return 'REASSIGNED'
  }
  return 'REVIEW_CONFIRMED'
 }
 if(t.domain==='property'){
  const owner='Duty'+s, backup='Backup'+s;
  const opts={clock:()=>now,portfolios:{[site]:{supervisor:owner,backups:[backup],coordinator:'Coordinator',contractor:'Maintenance'}}};
  const env={tenant,portfolio:site,eventId:'E'+s,observedAt:now-100,version:1};
  const row={tenant,id,priority:'emergency',minutesToDue:10,etaMinutes:low?90:10,openCase:false,accessConfirmed:false};
  let b=new PropertyHandoff(file,opts);
  try{
   if(conflict){
    const bad={...row};delete bad.etaMinutes;
    const r=b.ingest(env,[bad]);assert.equal(r.status,'REJECTED');assert.equal(r.decisions.length,0);assert.equal(r.warnings.length,1);
    b.close();b=new PropertyHandoff(file,opts);assert.equal(b.ingest(env,[bad]).replayed,true);assert.equal(b.warnings(site).length,1);env.version++;
   }
   const d=b.ingest(env,[row]).decisions[0];assert.equal(d.decision,'ESCALATE');assert.equal(d.owner,owner);assert.equal(d.entryPermitted,false);
   if(low)assert.equal(d.lateMinutes,80);
   if(change)b.transfer(site,id,owner,backup);
   b.close();b=new PropertyHandoff(file,opts);
   const record=b.lookup(site,id);assert.equal(record.owner,change?backup:owner);assert.equal(record.entryPermitted,false);
   if(conflict){assert.equal(b.warnings(site)[0].correctedVersion,2);b.dispose(site,env.eventId,owner,'reviewed');assert.equal(b.warnings(site).length,0)}
   return change?'TRANSFERRED':conflict?'WARNING_RECOVERED':'ESCALATED'
  }finally{b.close()}
 }
 if(t.domain==='field-service'){
  const owner='Dispatcher'+s;
  const config={tenant,start:0,end:480,sites:[{siteId:site,owner,resources:['T'],skill:'repair'}],workers:[{id:'T',origin:site,skills:conflict?[]:['repair']}],travel:{}};
  let book=new ShiftCapacity(file,config);
  const x={tenant,owner,siteId:site,visitId:id,worker:'T',start:s,end:s+40};
  try{
   if(low)assert.equal(book.claim({...x,visitId:'earlier'}).decision,'RESERVED');
   if(change){config.revision=book.transfer(site,owner,'Next');config.sites[0].owner='Next';assert.equal(book.claim(x).decision,'HOLD');x.owner='Next';x.revision=config.revision}
   const result=book.claim(x);assert.equal(result.reason,low?'OVERLAP':conflict?'NO_QUALIFICATION':'SIMULATED_ONLY');
   book.close();book=new ShiftCapacity(file,config);
   assert.equal(book.list(x).length,conflict?0:1);if(!low&&!conflict)assert.equal(book.claim(x).replayed,true);
   return result.reason
  }finally{book.close()}
 }
 let lots=new LotReservations(file);
 try{
  lots.register({tenant,id,required:s+1,available:s,qualityHold:false,openCase:false});
  lots.receive(id,'delivery',1);
  if(conflict)assert.throws(()=>lots.receive(id,'delivery',2),/Conflicting receipt/);
  if(change)lots.hold(id,'quality-lead');
  if(low)assert.equal(lots.claim(id,'earlier').reserved,1);
  const result=lots.claim(id,'primary');assert.equal(result.reserved,change||low?0:1);
  if(change)assert.equal(result.owner,'quality-lead');
  if(low)assert.equal(result.shortage,1);
  lots.close();lots=new LotReservations(file);
  assert.equal(lots.stock(id).reserved,change?0:1);
  assert.equal(lots.claim(id,'primary').reserved,result.reserved);
  return result.reason
 }finally{lots.close()}
}

