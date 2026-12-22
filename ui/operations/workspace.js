'use strict';
// One record identity follows the verified shift through every what-if calculation.
const workspace=(()=>{
 const nodes=[['West Depot','warehouse'],['Plant 01','plant'],['Utility Hub','power'],['Dispatch Hub','dispatch'],['Central Office','office']];
 const fields={hours:['Delay (h)',336],risk:['Loss risk (%)',100],margin:['Margin (%)',100],recovery:['Recovery (%)',100],cost:['Task cost ($)',100000],capacity:['Slots',10000]};
 const views={evidence:'evidencePanel',network:'networkPanel',impact:'simPanel',trace:'graph',public:'publicPanel'};
 const money=c=>(c/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
 const resource=()=>el('resource').value;
 const profile=()=>el('profile').value;
 const site=()=>el('site').value||'All sites';
 const metric=(title,v)=>'<div class="metric"><small>'+title+'</small><b>'+v+'</b></div>';
 let active='network',data,plan,batch,params,offset=0,selected=new Set(),ledger=new Set(),samples,publicSummary='';
 function bind(r,list){
  // Generate once in frozen ordinal order. Site filtering never reseeds commitments.
  el('profile').value='commerce';el('resource').value='R1';defaults();
  if(r.sandbox){
   el('brief').textContent='Original simulator · Unverified synthetic commitments. No shift evidence.';
   el('decisions').replaceChildren();el('raw').textContent='No verified shift attached.';
   attach(r,list);return;
  }
  el('brief').textContent=r.id+' · Whole case · '+fmt(r.records)+' records · '+r.siteChecks.length+' site checks · '+label(r.handoff)+' at '+r.focus+' · '+label(r.review.state)+' · '+r.review.attempts+' attempts · '+fmt(r.shift.receipts)+' internal receipts.';
  el('decisions').innerHTML=Object.entries(r.actions).map(([action,n])=>'<div class="breakdown">'+label(action)+'<b>'+fmt(n)+'</b></div>').join('');
  el('raw').textContent=JSON.stringify({...r,ontology:undefined},null,2);
  const sector={commerce:'commerce','field-service':'service',property:'property',manufacturing:'manufacturing'}[r.domain];
  el('profile').value=sector;el('resource').value='R1';defaults();attach(r,list);
 }
 function attach(r,list){
  let i=0;
  for(const row of Impact.rows(profile(),r.records,r.seed)){
   if(r.sandbox){
    list[i++]={site:row.resource,id:row.id,customer:row.customer,resource:row.resource,commitment:row,decision:row.state,reason:row.ticket?'EXISTING_TICKET':'NO_TICKET',action:row.state};
    continue;
   }
   const target=list[i++];
   const {id,...attrs}=row;
   target.customer=attrs.customer;target.resource=attrs.resource;target.commitment={...attrs,id:target.id};
  }
 }
 function defaults(){
  for(const [k,v] of Object.entries(Impact.defaults(profile())))el(k).value=v;
 }
 function map(){
  if(!result||!data)return;
  const narrow=mobile.matches;
  const points=narrow?[[88,95],[279,95],[185,265],[280,440],[88,440]]:[[143,145],[351,82],[636,86],[594,225],[320,228]];
  const counts=[0,0,0,0,0];
  for(const r of scope)counts[Number(r.resource.slice(1))-1]++;
  const links=[[0,1],[1,2],[0,4],[1,4],[1,3],[2,3],[3,4]];
  const lines=links.map(([a,b],i)=>{
   const [x,y]=points[a],[X,Y]=points[b];
   return netPath('M'+x+' '+y+' L'+((x+X)/2+Y-y)+' '+((y+Y)/2+(X-x)/4)+' '+X+' '+Y,i);
  }).join('');
  const art=nodes.map(([name,kind],i)=>{
   const on=resource()==='R'+(i+1);
   return '<g role="button" aria-pressed="'+on+'" aria-label="'+name+', '+counts[i]+' records" tabindex="0" transform="translate('+points[i].join(' ')+')">'+platform+window.machineArt(kind,'#fff')+
   '<rect x="-82" y="33" width="164" height="47" rx="5" fill="'+(on?'#fafafa':'#101010')+'" stroke="'+(on?'#fff':'#646464')+'"/><text y="52" text-anchor="middle">'+name+'</text><text y="70" text-anchor="middle" style="font-size:12px;fill:#c6d2ce">R'+(i+1)+' · '+fmt(counts[i])+' records</text></g>';
  }).join('');
  el('map').innerHTML='<svg viewBox="'+(narrow?'0 0 370 535':'0 0 790 325')+'" aria-label="Illustrated resource network">'+lines+art+'</svg>';
  el('map').querySelectorAll('g[role=button]').forEach((g,i)=>{
   g.onclick=()=>{
    const code='R'+(i+1);
    if(resource()!==code){el('resource').value=code;compute();announce()}
    el('map').querySelectorAll('g[role=button]')[i].focus({preventScroll:true});
   };
   g.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();g.onclick()}};
  });
  el('resourceSummary').innerHTML='<div><strong>'+nodes[Number(resource().slice(1))-1][0]+'</strong> · '+params.hours+'h delay · '+fmt(data.affected)+' newly late · '+fmt(data.impacted.length)+' customers<br><small>Illustrative connections · Modeled assignments across '+esc(site())+'</small></div><button id="model">Model response →</button>';
  el('model').onclick=()=>{wide(false);show('impact')};
 }
 function compute(){
  if(!result)return;
  params={};
  for(const [k,[,max]] of Object.entries(fields)){
   const input=el(k),value=input.valueAsNumber;
   input.value=params[k]=Number.isFinite(value)?Math.max(0,Math.min(max,Math.round(value))):Impact.defaults(profile())[k];
  }
  data=Impact.analyze(scope.map(r=>r.commitment),params.hours,'demo',resource());
  Object.assign(data,{sector:profile(),synthetic:true,incident:[result.id.replaceAll('/','-'),site().replace(' ',''),profile(),resource(),...Object.values(params)].join('-')});
  plan=Impact.plan(data,params);batch=Impact.taskBatch(data,plan);
  selected=new Set(plan.selected.map(g=>g.customer));ledger.clear();offset=0;el('receipt').textContent='';
  el('audience').value='all';
  const f=Impact.profiles[profile()];
  const parts=[['Other resources',data.unrelated],['Closed',data.closed],['Already late',data.prelate],['On time',data.safe],['Newly late',data.affected]];
  if(result.sandbox)el('metrics').innerHTML=metric('Commitments',fmt(data.total))+metric('Newly late',fmt(data.affected))+metric('Customers',fmt(data.impacted.length))+metric('Proposed tasks',fmt(batch.tasks.length));
  el('analysis').innerHTML='<h2>'+f.incident+' · '+site()+' / '+resource()+'</h2><div class="numbers">'+metric('Newly late',fmt(data.affected))+metric('Customers',fmt(data.impacted.length))+metric('Exposure',money(data.exposure))+metric('Est. net benefit',money(plan.net))+'</div>'+
   delayCurve(scope,resource(),params.hours,data.affected)+'<div class="segments">'+parts.map(([,v])=>'<i style="width:'+100*v/data.total+'%"></i>').join('')+'</div><div class="legend">'+parts.map(([k,v])=>k+' '+fmt(v)).join('　·　')+'</div>'+
   '<p>'+fmt(plan.existing)+' with existing tickets · '+fmt(plan.eligible)+' eligible · '+fmt(batch.tasks.length)+' proposed tasks<br>'+f.owner+' · '+f.move+'<br>Verify later · '+f.proof+'</p>'+
   '<details><summary>Response economics and assumptions</summary><p>Expected loss '+money(plan.atRisk)+' → '+money(plan.remaining)+' after response.<br>'+money(plan.selectedExposure)+' selected exposure × '+params.risk+'% risk × '+params.recovery+'% recovery = '+money(plan.saved)+' retained.<br>Contribution '+money(plan.contribution)+' − cost '+money(plan.cost)+' = '+money(plan.net)+' net.<br>Without recovery the same batch would lose '+money(plan.cost)+'. '+(plan.selectedExposure*params.risk*params.margin?'Break-even recovery '+(plan.cost*1e6/(plan.selectedExposure*params.risk*params.margin)).toFixed(2)+'%.':'')+'</p></details>';
  el('approve').disabled=el('tasks').disabled=!batch.tasks.length;
  el('approve').textContent='Simulate approval';el('affected').disabled=!data.affected;
  el('only').textContent='Only '+resource();
  if(el('only').getAttribute('aria-pressed')==='true')filter();
  customers();map();
 }
 function customers(){
  const list=el('audience').value==='existing'?data.impacted.filter(g=>g.ticket):el('audience').value==='selected'?plan.selected:data.impacted;
  el('customers').innerHTML=list.slice(offset,offset+8).map(g=>{
   const status=g.ticket?'Existing':ledger.has(g.customer)?'Simulated':selected.has(g.customer)?'Proposed':g.exposure*params.risk*params.margin*params.recovery/1e6<=params.cost*100+1e-7?'Skip':'Waitlist';
   const items=g.items.map(t=>'<div><button data-record="'+t.id+'">'+t.id+'</button> '+money(t.amount)+' · Planned '+t.planned+'h · Due '+t.due+'h · Late '+t.late+'h</div>').join('');
   return '<tr><td><details><summary>'+g.customer+'</summary>'+items+'</details></td><td>'+g.count+'</td><td>'+money(g.exposure)+'</td><td>'+status+'</td></tr>';
  }).join('');
  el('customers').querySelectorAll('button').forEach(b=>b.onclick=()=>{el('filter').value='All';el('search').value=b.dataset.record;filter();if(focusRow)lastSelection=focusRow;show('trace');el('graph').scrollIntoView({block:'nearest'})});
  el('customerCount').textContent=list.length?fmt(offset+1)+'–'+fmt(Math.min(list.length,offset+8))+' of '+fmt(list.length):'No customers in this view';
  el('back').disabled=offset===0;el('more').disabled=offset+8>=list.length;
 }
 function download(name,value){
  const a=document.createElement('a');a.download=name+'.json';a.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
 }
 function announce(){note(site()+' · '+resource()+' · '+params.hours+'h delay · '+fmt(data.affected)+' newly late. The response plan was recalculated.')}
 function answer(text){
  const id=text.match(/\bc\d+\b/i)?.[0]?.toUpperCase();
  if(id){
   const rows=scope.filter(r=>r.customer===id);
   if(!rows.length)return 'No such customer in the selected scope.';
   const group=data.impacted.find(g=>g.customer===id);
   return id+' · '+rows.length+' commitments in '+site()+'. '+(group?group.count+' newly late at '+resource()+' · '+money(group.exposure)+' · '+(ledger.has(id)?'Simulated':group.ticket?'Existing ticket':selected.has(id)?'Proposed':'Not selected')+'\n'+group.items.map(i=>i.id+' · '+i.late+'h late').join('\n'):'None newly late at '+resource()+'.');
  }
  const targets=nodes.map(([name],i)=>text.includes(name.toLowerCase())||text.split(/\W+/).includes('r'+(i+1))?i:-1).filter(i=>i>=0);
  if(targets.length>1)return 'Choose one resource at a time to inspect its impact.';
  if(targets.length){
   const code='R'+(targets[0]+1);
   if(code!==resource())return nodes[targets[0]][0]+' · '+code+' · '+fmt(scope.filter(r=>r.resource===code).length)+' records. Select this node to model its delay. The current plan stays on '+resource()+'.';
   text+=' network';
  }
  if(/customer|impact|delay|\blate\b|exposure|network|resource|benefit|revenue|task|cost|margin|risk|capacity|simulat/.test(text)){
   return site()+' · '+resource()+' · '+nodes[+resource().slice(1)-1][0]+' · '+params.hours+'h delay\n'+fmt(data.affected)+' newly late records across '+fmt(data.impacted.length)+' customers · '+money(data.exposure)+' exposure.\n'+fmt(batch.tasks.length)+' proposed tasks for '+params.capacity+' slots · '+fmt(ledger.size)+' simulated · '+money(plan.cost)+' cost · '+money(plan.net)+' estimated net benefit.';
  }
 }
 function publicData(){
  if(!samples)return;
  const m=Impact.publicTotals(samples.carriers),rank=el('rank').value;
  const rows=rank==='rate'?m.byRate:m.byCount;
  const limit=Math.min(1440,Math.max(0,Math.round(+el('limit').value)));el('limit').value=limit;
  const flights=samples.flights.filter(f=>f.delay_minutes>limit);
  const at=samples.flights.filter(f=>f.delay_minutes===limit).length;
  publicSummary='June 2026 · '+fmt(m.affected)+' cancellations / '+fmt(m.total)+' scheduled ('+(100*m.rate).toFixed(2)+'%). '+rows[0].entity+' leads by '+rank+'. Separate flight sample: '+flights.length+' above '+limit+' minutes, '+at+' at threshold and '+(samples.flights.length-at-flights.length)+' below.';
  el('carriers').innerHTML='<p>'+esc(publicSummary)+'</p><div class="scroll"><table><tr><th>Carrier</th><th>Scheduled</th><th>Cancelled</th><th>Rate</th></tr>'+rows.map(r=>'<tr><td>'+esc(r.entity)+'</td><td>'+fmt(r.total)+'</td><td>'+fmt(r.affected)+'</td><td>'+(100*r.affected/r.total).toFixed(2)+'%</td></tr>').join('')+'</table></div>';
  el('flights').innerHTML='<div class="scroll"><table><tr><th>Date</th><th>Flight</th><th>Route</th><th>Delay airport</th><th>Minutes</th><th>Over</th></tr>'+flights.map(f=>'<tr>'+[f.flight_date,f.marketing_carrier+' '+f.flight_number,f.origin+' → '+f.destination,f.delay_airport,f.delay_minutes,f.delay_minutes-limit].map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</table></div>';
 }
 function show(name){
  active=name;
  for(const [k,v] of Object.entries(views)){
   el(v).hidden=k!==name;el(k==='public'?'publicTab':k==='evidence'?'library':k).setAttribute('aria-pressed',String(k===name));
  }
  for(const id of ['queue','metrics','site'])el(id).hidden=name==='public'||(id==='site'&&result?.sandbox);
  if(name==='public'&&!samples)get('/public-samples').then(s=>{samples=s;publicData()}).catch(()=>{el('carriers').textContent='Reference data unavailable.'});
  history.replaceState(null,'',location.pathname+location.search+'#'+name);
 }
 function wide(on){
  const d=el('mapDialog');if(d.open===on)return;
  if(on){d.append(el('networkPanel'));d.showModal()}
  else{d.close();el('panels').prepend(el('networkPanel'))}
  el('wide').textContent=on?'Exit overlay':'Full overlay';el('wide').focus();
 }
 function init(){
  Impact.profiles.property={...Impact.profiles.advisory,title:'Property',incident:'Maintenance delay',owner:'Property coordinator',move:'Review access and alternate appointments',proof:'Confirm completed maintenance and site access'};
  for(const [key,p] of Object.entries(Impact.profiles))el('profile').add(new Option(p.title,key));
  nodes.forEach(([name],i)=>el('resource').add(new Option('R'+(i+1)+' · '+name,'R'+(i+1))));
  el('assumptions').innerHTML=Object.entries(fields).map(([k,[title,max]])=>'<label>'+title+'<input id="'+k+'" type="number" min="0" max="'+max+'" step="1"></label>').join('');
  el('assumptions').onsubmit=e=>e.preventDefault();
  el('assumptions').onchange=el('resource').onchange=()=>{compute();announce()};
  el('assumptions').onkeydown=e=>{if(e.key==='Enter')e.target.blur()};
  el('profile').onchange=()=>{defaults();attach(result,records);if(result.sandbox)changeScope();else{compute();filter()}announce()};
  el('reset').onclick=()=>{bind(result,records);if(result.sandbox)changeScope();else{compute();filter()}announce()};
  el('audience').onchange=()=>{offset=0;customers()};
  el('back').onclick=()=>{offset-=8;customers()};el('more').onclick=()=>{offset+=8;customers()};
  el('approve').onclick=()=>{
   const before=ledger.size;for(const task of batch.tasks)ledger.add(task.customer);
   el('receipt').textContent=(ledger.size-before)+' created · '+before+' already present · '+ledger.size+' checked locally. No delivery.';
   el('approve').textContent='Replay same batch';customers();
  };
  el('tasks').onclick=()=>download('tasks',batch);
  el('affected').onclick=()=>download('affected',{incident:data.incident,synthetic:true,assumptions:params,resource:resource(),customers:data.impacted});
  el('rank').onchange=el('limit').onchange=publicData;
  el('motion').hidden=reduceMotion.matches;
  el('motion').onclick=()=>{
   motion=!motion;map();graph();
   el('motion').textContent=motion?'Pause':'Play';
   el('motion').setAttribute('aria-label',motion?'Pause network motion':'Play network motion');
  };
  el('wide').onclick=()=>wide(!el('mapDialog').open);
  el('mapDialog').oncancel=e=>{e.preventDefault();wide(false)};
  for(const name of Object.keys(views))el(name==='public'?'publicTab':name==='evidence'?'library':name).onclick=()=>show(name);
  document.querySelectorAll('header a[href^="#"]').forEach(a=>a.onclick=e=>{e.preventDefault();show(a.hash.slice(1));document.querySelector('main').scrollTop=0;window.scrollTo(0,0)});
  mobile.addEventListener('change',map);
  if(Object.hasOwn(views,location.hash.slice(1)))active=location.hash.slice(1);
 }
 return {init,bind,scopeChanged:compute,answer,publicAnswer:()=>publicSummary||'Public data unavailable.',show,get active(){return active}};
})();
function showView(view){workspace.show(view)}
