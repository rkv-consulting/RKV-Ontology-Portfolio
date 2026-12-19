'use strict';
// Offline renderer. A trusted fixture supplies a current principal, ownership
// ledger, and scoped warnings. Static files must be discarded at handoff.
const {buildPagedQueues}=require('./work-queues.cjs');
const {sample}=require('./shift.cjs');
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(v);
const validTime=v=>Number.isSafeInteger(v)&&v>=0&&v<=8640000000000000;
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const linked=(name,id,lineId)=>JSON.stringify([name,id,lineId??null]);
const handoffs={
 commerce:'Check line coverage with fulfillment.',
 fieldService:'Ask dispatch to confirm qualifications, travel and capacity.',
 property:'Route urgent work to the duty supervisor. Confirm access separately.',
 manufacturing:'Confirm inventory with planning. Only quality can release a lot.'
};
function operatorEvidence(pages,principal,options={}){
 const {at,zone='UTC',page=1,pageSize=100,assignments=[],warnings=[]}=options;
 if(!validTime(at)||!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500)
  throw Error('Invalid shift time or page');
 new Intl.DateTimeFormat('en-US',{timeZone:zone});
 const tenant=pages?.[0]?.tenant;
 if(principal?.active!==true||principal.tenant!==tenant)throw Error('Access denied');
 const {queues}=buildPagedQueues(pages);
 const groups=Object.entries(queues).filter(([,q])=>principal.role==='supervisor'||principal.role===q.role);
 if(!groups.length)throw Error('Access denied');
 const ledger=new Map(),rows=[];
 for(const a of assignments){
  if(!a||a.tenant!==tenant||!groups.some(([n])=>n===a.domain))continue;
  if(!validId(a.id)||!validId(a.owner)||!validTime(a.observedAt)||a.observedAt>at||!validTime(a.dueAt)||a.dueAt<a.observedAt)throw Error('Invalid assignment');
  const key=linked(a.domain,a.id,a.lineId);if(ledger.has(key))throw Error('Ambiguous assignment');
  ledger.set(key,a);
 }
 for(const [domain,q] of groups){
  const items=principal.role==='supervisor'&&q.intakeAlert?[q.intakeAlert,...q.items]:q.items;
  for(const r of items){
   const id=r.id??r.orderId??null;
   const a=id&&!r.reason.startsWith('DUPLICATE_')?ledger.get(linked(domain,id,r.lineId)):undefined;
   rows.push({domain,role:q.role,id,lineId:r.lineId??null,decision:r.decision,reason:r.reason,
    owner:a?.owner??null,dueAt:a?.dueAt??null,observedAt:a?.observedAt??null,detail:r,handoff:handoffs[domain]});
  }
 }
 const seen=new Set();
 if(principal.role==='supervisor')for(const w of warnings){
  if(w?.tenant!==tenant||!Array.isArray(principal.portfolios)||!principal.portfolios.includes(w.portfolio)||w.disposition!=null)continue;
  if(!validId(w.portfolio)||!validId(w.eventId)||!validId(w.owner)||w.kind!=='UNVERIFIED_EMERGENCY'||w.entryPermitted!==false||
     !Number.isSafeInteger(w.version)||w.version<1||!validTime(w.visibleAt)||w.visibleAt>at)throw Error('Invalid warning evidence');
  const key=JSON.stringify([w.portfolio,w.eventId]);if(seen.has(key))throw Error('Conflicting warnings');seen.add(key);
  const observedAt=validTime(w.observedAt)&&w.observedAt<=at?w.observedAt:null;
  rows.push({domain:'property',role:'supervisor',id:w.eventId,lineId:null,decision:'URGENT',reason:w.kind,
   owner:w.owner,dueAt:w.visibleAt,observedAt,detail:{portfolio:w.portfolio,version:w.version,entryPermitted:false},
   handoff:'Escalate immediately. Check the rejected import and record a supervisor disposition. No entry permission.'});
 }
 const priority=r=>r.decision==='URGENT'?0:r.decision==='HOLD'||r.decision==='SHORT'||r.decision==='REVIEW'||r.decision==='WAITLIST'||r.decision==='ACTION'||r.decision==='BLOCKED'?1:2;
 rows.sort((a,b)=>priority(a)-priority(b)||Number(!!a.owner)-Number(!!b.owner)||(a.dueAt??Infinity)-(b.dueAt??Infinity)||(a.observedAt??Infinity)-(b.observedAt??Infinity));
 const total=rows.length,pageCount=Math.max(1,Math.ceil(total/pageSize));
 if(page>pageCount)throw Error('Page out of range');
 return {tenant,role:principal.role,at,zone,page,pageCount,total,items:rows.slice((page-1)*pageSize,page*pageSize)};
}
function renderOperatorPage(pages,principal,options={}){
 const view=operatorEvidence(pages,principal,options);
 const fmt=new Intl.DateTimeFormat('en-US',{timeZone:view.zone,dateStyle:'medium',timeStyle:'long'});
 const stamp=t=>t==null?'Unknown':esc(fmt.format(t));
 const details=view.items.map(r=>{
  const ref=[r.domain,r.id??'Intake',r.lineId].filter(Boolean).map(esc).join(' / ');
  const due=r.reason==='UNVERIFIED_EMERGENCY'?'Immediate':stamp(r.dueAt);
  const info=Object.entries(r.detail).map(([k,v])=>esc(k)+' = '+esc(v)).join(' · ');
  return '<li><details><summary><strong>'+esc(r.decision)+'</strong> · '+ref+' · '+esc(r.reason)+' · '+esc(r.owner??'Unassigned')+' · Due '+due+'</summary><p>Observed '+stamp(r.observedAt)+' · '+esc(r.role)+'</p><p>'+info+'</p><p>'+esc(r.handoff)+'</p></details></li>';
 }).join('');
 const href='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(view));
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RKV shift handoff</title><style>body{max-width:60rem;margin:auto;padding:1rem;line-height:1.55;font-family:system-ui;color:#103337;overflow-wrap:anywhere}summary{padding:.8rem 0;cursor:pointer}li{border-top:1px solid #879c98}summary:focus-visible,a:focus-visible{outline:3px solid #1663cf}strong{color:#912c15}</style><main><h1>Shift handoff</h1><p>Read-only simulation · '+esc(view.tenant)+' · '+esc(view.role)+' · '+stamp(view.at)+' · '+esc(view.zone)+'</p><p>Page '+view.page+' of '+view.pageCount+' · '+view.total+' total records. Request the next snapshot from the facilitator. Recheck missing or outdated evidence before deciding.</p><ol>'+details+'</ol><a download="operator-page.json" href="'+href+'">Download this page of evidence</a></main></html>';
}
if(require.main===module){
 const x=sample(),at=Date.parse('2026-12-18T14:00:00Z'),tenant=x.tenant;
 const assignments=[['commerce','K3','L1','Kai'],['fieldService','V1',null,'Lee'],['fieldService','V2',null,'Lee'],['property','P7',null,'Sam'],['manufacturing','M2',null,'Jo']].map(([domain,id,lineId,owner],i)=>({tenant,domain,id,lineId,owner,observedAt:at-15000,dueAt:at+60000*(i+1)}));
 const warnings=[{tenant,portfolio:'north',eventId:'E7',version:1,kind:'UNVERIFIED_EMERGENCY',owner:'Duty',observedAt:at-10000,visibleAt:at,entryPermitted:false}];
 console.log(renderOperatorPage([x],{active:true,tenant,role:'supervisor',portfolios:['north']},{at,zone:'America/New_York',assignments,warnings}));
}
module.exports={operatorEvidence,renderOperatorPage};
