'use strict';
const el=id=>document.getElementById(id),fmt=n=>n.toLocaleString('en-US');
const label=s=>s.toLowerCase().replace(/[-_]/g,' ').replace(/^./,c=>c.toUpperCase());
let motion=true;const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
const mobile=matchMedia('(max-width:740px)');
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
let lastSelection=null;
let cases=[],result=null,records=[],scope=[],filtered=[],focusRow,offset=0;
function note(text,question=false){
 const p=document.createElement('p');p.textContent=text;p.className=question?'question':'';
 el('conversation').append(p);el('conversation').scrollTop=el('conversation').scrollHeight;
}
function decode(r){
 const o=r.ontology,a=atob(o.decisionCodes),b=atob(o.proposalCodes);
 if(a.length!==2*r.records||b.length!==a.length)throw Error();
 const code=(s,i)=>s.charCodeAt(i*2)+256*s.charCodeAt(i*2+1);
 const decoded=Array.from({length:r.records},(_,i)=>{
  const site='S'+((i+r.seed)%r.sites);
  const [decision,reason,,,owner,state]=o.decisions[code(a,i)];
  const [action]=o.proposals[code(b,i)];
  return {site,id:site+'R'+i,decision,reason,owner,state,action};
 });
 for(const [name,state] of [['holds','HELD'],['stale','REAPPROVAL'],['receipts','REVIEWED']]){
  if(decoded.filter(row=>row.state===state).length!==r.shift[name])throw Error();
 }
 if(decoded.filter(row=>row.state).length!==r.shift.exceptions)throw Error();
 return decoded;
}
function describe(r){
 if(result.sandbox)return r.id+' · '+r.customer+' · '+r.resource+' · '+label(r.action)+' · Planned '+r.commitment.planned+'h · Due '+r.commitment.due+'h';
 return r.id+' · '+r.customer+' · '+r.resource+' · '+label(r.action)+' · '+label(r.reason)+' · '+(r.owner||'No exception owner')+' · '+(r.state?label(r.state):'No exception receipt');
}
function graph(){
 if(!result||!focusRow)return;
 const r=focusRow;
 const kind={commerce:'warehouse',manufacturing:'plant',property:'office','field-service':'dispatch'}[result.domain];
 const objects=[[kind,r.site,'Site'],['office',r.id,'Record'],['plant',label(r.action),'Proposal'],['dispatch',r.owner||'Unassigned','Exception owner'],['power',r.state?label(r.state):'No receipt','Readback']];
 const xy=mobile.matches?[[92,92],[282,92],[282,264],[92,264],[185,436]]:[[105,165],[306,165],[553,84],[553,255],[780,255]];
 const links=[[0,1],[1,2],...(r.owner?[[1,3],[3,4]]:[])];
 const paths=links.map(([i,j],k)=>netPath('M'+xy[i].join(' ')+' L'+xy[j].join(' '),k)).join('');
 const nodes=objects.map(([art,name,role],i)=>{
  if(i>2&&!r.owner)return '';
  return '<g transform="translate('+xy[i].join(' ')+')" tabindex="0" role="button" aria-label="'+esc(role+' '+name)+'">'+platform+window.machineArt(art,'#fff')+
   '<rect x="-88" y="39" width="176" height="47" rx="9" fill="#181a1c" stroke="#505454"/><text text-anchor="middle" y="56" style="font-size:12px;fill:#b7bdbc">'+role+'</text><text text-anchor="middle" y="75" style="font-size:14px">'+esc(name)+'</text></g>';
 }).join('');
 el('canvas').innerHTML='<svg aria-label="Record relationships" viewBox="'+(mobile.matches?'0 0 375 '+(r.owner?535:360):'0 0 888 350')+'">'+paths+nodes+'</svg>';
 const detail=extra=>{el('details').innerHTML='<b>'+esc(r.id)+'</b>　'+esc(describe(r).split(' · ').slice(1).join('　/　'))+(extra?'<br>'+esc(extra):'')};
 detail('');
 el('canvas').querySelectorAll('g[role=button]').forEach((node,i)=>{
  node.onclick=()=>detail([r.site+' has '+fmt(scope.filter(x=>x.site===r.site).length)+' records in this shift.',r.id+' belongs to '+r.site+'. Queue decision: '+label(r.decision)+'.','Business proposal only. No live action was taken.',r.owner+' is the owner recorded in this exception ledger.',r.state==='REAPPROVAL'?'The previous approval is stale. A new review is required.':'This result is internal to the synthetic shift.'][i]);
  node.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();node.onclick()}};
 });
}
function table(){
 const body=el('rows');body.replaceChildren();
 for(const r of filtered.slice(offset,offset+20)){
  const tr=body.insertRow(),button=document.createElement('button');
  tr.classList.toggle('chosen',focusRow===r);
  button.textContent=r.id;button.setAttribute('aria-pressed',String(focusRow===r));
  button.onclick=()=>selectRow(r);tr.insertCell().append(button);
  for(const value of [r.customer,r.resource,label(r.action),label(r.reason),r.owner||'—',label(r.state||'—')]){
   tr.insertCell().textContent=value;
  }
 }
 el('range').textContent=filtered.length?(offset+1)+'–'+Math.min(offset+20,filtered.length)+' of '+fmt(filtered.length):'No matching records';
 el('prev').disabled=!offset;el('next').disabled=offset+20>=filtered.length;
}
function selectRow(r){
 lastSelection=focusRow=r;showView('trace');graph();
 el('rows').querySelectorAll('tr').forEach((tr,j)=>{
  const chosen=filtered[offset+j]===r;
  tr.classList.toggle('chosen',chosen);
  tr.querySelector('button').setAttribute('aria-pressed',String(chosen));
 });
}
function filter(){
 const f=el('filter').value,q=el('search').value.trim().toUpperCase();
 const prefix=q.endsWith('*')?q.slice(0,-1):null;
 const exact=/^(S\d+R\d+|K\d{7})$/.test(q);
 filtered=scope.filter(r=>(el('only').getAttribute('aria-pressed')!=='true'||r.resource===el('resource').value)&&(f==='All'||r.action===f)&&(prefix!==null?r.id.startsWith(prefix):exact?r.id===q:r.id.includes(q)));
 // Automatic matches are temporary until the operator chooses a row.
 const retained=filtered.indexOf(lastSelection);
 offset=retained<0?0:Math.floor(retained/20)*20;
 focusRow=filtered[retained<0?0:retained]??null;if(focusRow)graph();else{el('canvas').replaceChildren();el('details').textContent='No matching record'}
 table();
}
function counts(){
 return [scope.length,scope.filter(r=>r.state).length,scope.filter(r=>r.state==='HELD').length,scope.filter(r=>r.state==='REAPPROVAL').length];
}
function changeScope(){
 scope=records.filter(r=>!el('site').value||r.site===el('site').value);
 el('filter').replaceChildren(new Option('All decisions','All'),...Array.from(new Set(scope.map(r=>r.action)),a=>new Option(label(a),a)));
 el('search').value='';el('only').setAttribute('aria-pressed','false');
 lastSelection=focusRow=scope.find(r=>r.id===result.focus)||scope.find(r=>r.state)||scope[0];filter();
 workspace.scopeChanged();
 const c=counts();
 if(result.sandbox){
  el('conversation').replaceChildren();
  note('Original simulator · '+fmt(scope.length)+' commitments. Ask about customers, delays, proposed tasks or a commitment ID.');
  return;
 }

 el('conversation').replaceChildren();
 note(label(result.domain)+' · '+(el('site').value||'All sites')+'\n'+fmt(c[1])+' exceptions across '+fmt(c[0])+' records.');
 renderTelemetry(scope,c);
}
function answer(q){
 const text=q.toLowerCase(),ids=text.match(/\b(?:s\d+r\d+|k\d{7})\b/g)||[];
 if(!/^(can you explain|could you explain|please explain|why|when|where|what|who|how|explain|show|did|was|is|has)\b/.test(text)&&/\b(send|approve|release|delete|write|dispatch|assign|cancel|transfer)\b/.test(text))return 'Read only. I cannot change, approve or dispatch work.';
 if(workspace.active==='public')return workspace.publicAnswer(text);
 if(ids.length>1)return 'Ask about one record at a time.';
 if(ids.length){
  const row=scope.find(r=>r.id===ids[0].toUpperCase());
  if(!row)return 'That record is outside this case or site. Check the ID.';
  if(!row.commitment)return 'Commitment evidence unavailable. Reload this case.';
  el('filter').value='All';lastSelection=row;el('search').value=row.id;el('only').setAttribute('aria-pressed','false');filter();showView('trace');return describe(row)+' · '+(row.commitment.state==='open'?'Planned '+row.commitment.planned+'h, due '+row.commitment.due+'h.':label(row.commitment.state)+'.');
 }
 if(/\bs\d+\b|\b\w+-\d+\b/.test(text))return 'Use the site selector or enter a full record ID such as '+scope[0].id+'.';
 const impactReply=workspace.answer(text);if(impactReply)return impactReply;
 if(result.sandbox&&/receipt|recover|crash|backup|attempt|handoff|exception|stale|held|holds?/.test(text))return 'This sandbox has no shift ledger. Choose a registered case for ledger evidence.';
 if(/receipt/.test(text))return (el('site').value||'All sites')+' · '+fmt(scope.filter(r=>r.state==='REVIEWED').length)+' internal receipts.';
 if(/recover|crash|backup|attempt|handoff/.test(text)){
  if(el('site').value)return 'Choose All sites for whole-case recovery and handoff evidence.';
  const r=result.review;
  return 'Whole case · '+label(result.handoff)+' at '+result.focus+'. Review: '+label(r.state)+'. Attempts: '+(r.attempts??'unreported')+'. Backup restore: '+(r.restored?'confirmed':'unconfirmed')+'. Internal receipts: '+fmt(result.shift.receipts)+'.';
 }
 const selected=/\b(selected|focus|this record|this exception|this order)\b/.test(text);
 if(!selected&&/\b(exceptions?|stale|held|holds?)\b/.test(text)){
  const [n,e,h,s]=counts();
  const reasons=new Map();
  for(const r of scope)if(r.state)reasons.set(r.reason,(reasons.get(r.reason)||0)+1);
  const lines=Array.from(reasons,([reason,count])=>label(reason)+' · '+fmt(count));
  return (el('site').value||'All sites')+' · '+fmt(n)+' records, '+fmt(e)+' exceptions, '+fmt(h)+' held and '+fmt(s)+' stale.'+
   (lines.length?'\nException reasons across the site selection\n'+lines.join('\n'):'');
 }
 if(selected)return focusRow?describe(focusRow):'Select a matching record first.';
 if(/decision|proposal|breakdown|actions/.test(text)){
  const totals=new Map();for(const r of scope)totals.set(r.action,(totals.get(r.action)||0)+1);
  return Array.from(totals,([a,n])=>label(a)+' · '+fmt(n)).join('\n');
 }
 if(/summary|exception|stale|held|hold|records|overview|how many/.test(text)){
  const [n,e,h,s]=counts();return (el('site').value||'All sites')+' · '+fmt(n)+' records, '+fmt(e)+' exceptions, '+fmt(h)+' held and '+fmt(s)+' stale. Counts cover the full site selection.';
 }
 if(/owner|selected|focus|why|this record|explain/.test(text))return focusRow?describe(focusRow):'Select a matching record first.';
 return 'I can look up a record, explain the selected decision, summarize exceptions or check recovery.';
}
async function get(path,method='GET'){
 const res=await fetch(path,{method,cache:'no-store'});if(!res.ok)throw Error();return res.json();
}
async function loadCase(){
 const i=el('choose').selectedIndex,t=cases[i];
 el('choose').disabled=el('refresh').disabled=true;
 result=focusRow=lastSelection=null;scope=[];filtered=[];records=[];
 expand(false);el('workspace').hidden=true;el('conversation').replaceChildren();el('prompt').value='';
 el('state').textContent='Running the shift and checking the reference…';
 history.replaceState(null,'','?case='+i+location.hash);
 try{
  if(t.sandbox){
   result=t;workspace.bind(t,records);
   el('site').replaceChildren(new Option('All resources',''));
   el('workspace').hidden=false;changeScope();showView('impact');
   el('state').textContent='Original simulator · Seed 42 · Synthetic sandbox only · No shift verification';
   return;
  }
  const r=await get('/run/'+i,'POST');
  if(r.domain!==t.domain||r.id!==t.id||r.status!=='BLOCKED'||r.diagnostic!=='PASS'||r.records!==t.records||r.sites!==t.sites||r.seed!==t.seed)throw Error();
  records=decode(r);result=r;workspace.bind(r,records);
  el('site').replaceChildren(new Option('All sites',''),...Array.from({length:r.sites},(_,j)=>new Option('S'+j)));
  el('workspace').hidden=false;changeScope();showView(workspace.active);document.querySelector('main').scrollTop=0;
  el('state').innerHTML='<strong>Reference matched</strong>　·　Synthetic shift　·　'+r.sites+' site(s)　·　Formal acceptance deferred';
 }catch{
  result=focusRow=lastSelection=null;scope=[];filtered=[];records=[];
  el('conversation').replaceChildren();el('workspace').hidden=true;el('state').textContent='Evidence unavailable. Retry this case. No sample data substituted.';
 }finally{el('choose').disabled=el('refresh').disabled=false}
}
el('refresh').onclick=el('choose').onchange=loadCase;
el('only').onclick=()=>{el('only').setAttribute('aria-pressed',String(el('only').getAttribute('aria-pressed')!=='true'));filter()};
el('site').onchange=()=>{changeScope();showView(workspace.active)};el('filter').onchange=el('search').oninput=filter;
function pageBy(step){
 offset+=step;focusRow=filtered[offset];
 // Browsing a narrowed queue changes the displayed row only.
 if(!el('search').value.trim()&&el('filter').value==='All'&&el('only').getAttribute('aria-pressed')!=='true'){
  lastSelection=focusRow;
 }
 table();graph();
 if(el(step>0?'next':'prev').disabled)el('rows').querySelector('button')?.focus();
}
el('prev').onclick=()=>pageBy(-20);el('next').onclick=()=>pageBy(20);
const overlay=el('overlay');
function expand(on){
 if(on===overlay.open)return;
 if(on){
  overlay.append(el('graph'));el('expand').textContent='Exit overlay';
  overlay.showModal();el('expand').focus();
 }else{
  overlay.close();el('panels').append(el('graph'));el('expand').textContent='Full overlay';el('expand').focus({preventScroll:true});
 }
}
el('expand').onclick=()=>expand(!overlay.open);
overlay.oncancel=e=>{e.preventDefault();expand(false)};
mobile.onchange=graph;
const compact=matchMedia('(max-width:1050px)');
compact.onchange=()=>{el('chat').hidden=compact.matches};
el('chat').hidden=compact.matches;el('toggle').onclick=()=>{el('chat').hidden=!el('chat').hidden};el('close').onclick=()=>el('chat').hidden=true;
el('ask').onsubmit=e=>{
 e.preventDefault();const q=el('prompt').value.trim();if(!q)return;
 note(q,true);note(result?answer(q):'No verified case available.');el('prompt').value='';
};
el('prompt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();el('ask').requestSubmit()}};
for(const q of ['Customer impact','Net benefit','Explain selected record','Decision breakdown','Check recovery']){
 const b=document.createElement('button');b.textContent=q;b.onclick=()=>{el('prompt').value=q;el('ask').requestSubmit()};el('suggestions').append(b);
}
workspace.init();
get('/cases').then(data=>{
 if(data.length!==240)throw Error();cases=data;
 for(const t of data)el('choose').add(new Option(label(t.domain)+' · '+fmt(t.records)+' · '+label(t.scenario)+' · '+t.seed,t.id));
 const group=document.createElement('optgroup');group.label='Original simulator · No verification';
 for(const size of [250,10000,100000,1000000]){
  const id='sandbox/'+size;
  cases.push({id,domain:'commerce',records:size,seed:42,sandbox:true});
  group.append(new Option('Simulator · '+fmt(size)+' commitments',id));
 }
 el('choose').append(group);
 const n=Number(new URLSearchParams(location.search).get('case')||0);
 el('choose').selectedIndex=Number.isInteger(n)&&cases[n]?n:0;return loadCase();
}).catch(()=>{el('state').textContent='Library unavailable. Start node rehearsal/preview.cjs and reload.';el('refresh').disabled=true});
