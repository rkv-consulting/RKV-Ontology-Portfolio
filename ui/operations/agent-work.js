'use strict';
let focusId=new URLSearchParams(location.search).get('record');
let pendingCheck=null;
const operationFor=r=>Object.values(profiles).find(p=>p.label===sites[r.site].domain);
const recordStamp=r=>JSON.stringify([r.id,r.site,r.owner,r.p,r.value,r.due,r.why,r.next,sites[r.site].source]);
function activeRecord(){
 const a=scoped(), r=a.find(s=>s.id===focusId)||a.find(s=>s.p===0)||a[0];
 focusId=r.id;
 return r
}
function inspectCase(r){
 const others=scoped();
 const priority=[...others].sort((a,b)=>a.p-b.p||a.due-b.due||b.value-a.value);
 const position=priority.indexOf(r)+1, siteObj=sites[r.site];
 const verified=!!siteObj&&!!r.owner&&!!r.why&&!!r.next&&Number.isSafeInteger(r.value)&&r.value>=0&&r.due>=0&&others.filter(a=>a.id===r.id).length===1;
 return {stamp:recordStamp(r),id:r.id,scope:site,verified,source:siteObj.source,at:now(),urgency:pri[r.p],position,total:priority.length,
   assignment:r.owner,proposal:r.next,reason:r.why,exposure:r.value,already:!!db.reviews[r.id]}
}
function chosenAgent(id){
 const r=find(id);
 if(!r)return;
 if(site>=0&&r.site!==site)site=r.site;
 focusId=id;pendingCheck=null;go('agents')
}
function agentView(){
 const r=activeRecord(),s=sites[r.site],pf=operationFor(r),receipt=db.reviews[r.id],report=db.runs?.[r.id];
 const ready=report?.verified&&report.stamp===recordStamp(r)&&report.scope===site;
 const busy=pendingCheck===r.id;
 const checkText=busy?'Checking…':ready?'Run again':'Run checks';
 const opts=scoped().map(x=>`<option value="${x.id}" ${r===x?'selected':''}>${x.id} · ${x.title}</option>`).join('');
 const steps=[
  ['Intake agent',s.source,ready?report.reason:'Match the selected record to a source, site and owner.',ready?'Checked':'Pending'],
  [pf.rule+' agent','Priority and impact',ready?`${report.urgency} priority. Ranked ${report.position} of ${report.total} by urgency, due time and exposure. ${money(report.exposure)} at risk.`:'Rank this case against the other open items in scope.',ready?'Ranked':'Pending'],
  ['Routing agent',ready?r.owner:'Proposed owner',ready?report.proposal:'Draft a review for the record owner and check for an existing task.',ready?(receipt?'Task exists':'Proposed'):'Pending'],
  ['Human approval','Internal review',receipt?`${receipt.state} for ${r.owner} at ${fmt(receipt.at)}. The underlying exception is still open.`:pf.blocked,receipt?receipt.state:ready?'Your decision':'Waiting']
 ];
 return `<section class="panel agentFocus"><div class="panehead"><h2>Case workspace</h2><div class="grow"></div><span class="badge">Local rules</span></div>
 <div class="padded stack"><label for="casePick">Select an exception</label><select id="casePick">${opts}</select>
 <div class="agentFacts"><span>${s.name}</span>${tag(r)}<span>${r.due} min left</span><span>${money(r.value)} at risk</span></div>
 <div class="row"><button class="btn primary" data-do="inspect:${r.id}" ${busy?'disabled':''}>${icon('play',15)}${checkText}</button>${btn('Open record','record:'+r.id,'box')}<div class="grow"></div><small>${ready?'Last checked '+fmt(report.at):'Synthetic records only'}</small></div></div></section>
 <section class="panel"><div class="panehead"><h2>Decision trace</h2><div class="grow"></div><small>${r.id}</small></div><div class="trace" aria-live="polite">
 ${steps.map(([agent,sub,detail,state],i)=>`<div class="traceRow ${ready&&i<3||receipt&&i===3?'checked':''}"><span class="stepMark">${icon((ready&&i<3||receipt&&i===3)?'check':['box','filter','jobs','lock'][i],17)}</span><div><strong>${agent}</strong><small>${sub}</small></div><p>${esc(detail)}</p><span class="badge">${state}</span></div>`).join('')}</div>
 <div class="reviewBar">${receipt?btn('View review tasks','go:jobs','jobs','btn primary'):ready?btn('Preview review task','approve:'+r.id,'jobs','btn primary'):'<small>Run checks to prepare a review. Only you can confirm a task.</small>'}${btn('Activity log','go:history','history')}</div></section>
 <p class="muted">This rehearsal reads synthetic records and writes only to this browser. No crew, supplier or customer is contacted.</p>`
}
function runCheck(id){
 if(pendingCheck||!scoped().some(r=>r.id===id))return;
 const r=find(id),modeAtStart=site;
 pendingCheck=id;render();
 setTimeout(()=>{
   if(pendingCheck!==id)return;
   pendingCheck=null;
   if(page!=='agents'||modeAtStart!==site||focusId!==id)return;
   const report=inspectCase(r);
   if(!report.verified){render();toast('Incomplete record. No task prepared.');return}
   (db.runs??={})[id]=report;
   db.log.unshift({title:'Agent checks completed · '+id,ids:[id],at:report.at,brief:[report.source,report.reason,'Rank '+report.position+' of '+report.total,'Owner · '+r.owner,report.proposal,report.already?'Existing review retained.':'Awaiting your approval.'].join('\n')});
   const reply=report.already?'A review for '+id+' already exists. I left it unchanged.':id+' is ranked '+report.position+' of '+report.total+'. '+report.proposal+' The proposed owner is '+r.owner+'.';
   push('reply',reply,[r],report.already?[['View tasks','go:jobs']]:[['Preview review task','approve:'+id]],'Local checks · '+safename(r));
   render();$('#main [data-do^="approve:"]')?.focus({preventScroll:true})
 },reduceMotion.matches?0:450)
}
const safename=r=>sites[r.site].name;
function approveChecked(id){
 const r=find(id),c=db.runs?.[id];
 if(!c?.verified||!r||c.scope!==site||c.stamp!==recordStamp(r)){toast('The selection changed. Run checks again.');return}
 stage([id])
}
function agentEvent(k,v){
 if(k==='agent')chosenAgent(v);
 if(k==='inspect')runCheck(v);
 if(k==='approve')approveChecked(v);
 if(k==='business')businessMenu();
 if(k==='station')stageInfo(+v);
 if(k==='preset')visitBusiness(v);
 if(k==='custom'&&$('#size').reportValidity())visitBusiness($('#industry').value,Number($('#size').value))
}
