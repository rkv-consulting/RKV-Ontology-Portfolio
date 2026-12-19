'use strict';
const $=s=>document.querySelector(s), esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={agents:'M5 6h14v13H5zM9 10v2m6-2v2m-6 4h6M12 6V2M2 10v5m20-5v5',lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',pause:'M7 5v14M17 5v14',play:'M6 4l13 8-13 8Z',
 overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',queue:'M9 5h12M9 12h12M9 19h12M2 5l1.5 1.5L6 3.5M2 12l1.5 1.5L6 10M2 19l1.5 1.5L6 17',map:'M9 3h6v5H9zM2 16h6v5H2zM16 16h6v5h-6zM12 8v4M5 16v-4h14v4',chart:'M4 19V5M4 19h17M8 15v-4M13 15V5M18 15V8',history:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 0 1 6 .3c0 2.4-3 2.5-3 5M12 17h.01',settings:'M9 3l1-1h4l1 3 2 1 3-.2 2 4-2 2v2l1 3-3 3-3-1-2 3H9l-1-3-3 1-3-4 2-3v-2L2 8l3-3 3 1z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',down:'M6 9l6 6 6-6',right:'m9 6 6 6-6 6',close:'M5 5l14 14M5 19 19 5',plus:'M12 5v14M5 12h14',minus:'M5 12h14',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15.5 15.5 21 21',bell:'M5 10a7 7 0 0 1 14 0c0 6 2 6 2 7H3c1-2 2-2 2-7M10 20q2 3 4 0',spark:'M10.5 3Q11 12 20 13 11.3 14 10.5 22 9 14 2 13 9 11 10.5 3ZM19 2v6M16 5h6',send:'M3 3 22 12 3 21l3-9-3-9ZM6 12h10',pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',expand:'M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6',columns:'M3 4h18v16H3zM10 4v16M3 10h18',filter:'M3 6h9M16 6h5M16 3v6M3 18h4M11 18h10M7 15v6',download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',check:'M4 12l5 5L20 6',box:'M12 2 2 7v10l10 5 10-5V7L12 2M2 7l10 5 10-5M12 12v10M7 4.5l10 5',warn:'M12 3 2 21h20L12 3M12 9v5M12 17h.01',jobs:'M4 5h16v17H4zM9 3h6v4H9zM8 12h8M8 16h6',db:'M3 6a9 4 0 1 0 18 0 9 4 0 1 0-18 0M3 6v12a9 4 0 0 0 18 0V6M3 12a9 4 0 0 0 18 0',copy:'M8 8h13v13H8zM3 15V3h12'};
const icon=(name,n=18)=>'<svg aria-hidden="true" viewBox="0 0 24 24" width="'+n+'" height="'+n+'" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="'+paths[name]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(e=>e.innerHTML=icon(e.dataset.icon,e.id==='company'?14:18));
const sites=[
 ['West Depot','warehouse','Commerce','Order management',421,96.8,143,145],
 ['Plant 01','plant','Manufacturing','Production ledger',568,93.6,351,79],
 ['Utility Hub','power','Field service','Service schedule',239,99.1,636,86],
 ['Dispatch Hub','dispatch','Field service','Fleet schedule',332,97.2,594,219],
 ['Central Office','office','Property','Facilities register',124,99.2,320,220]
].map(([name,kind,domain,source,volume,sla,x,y],id)=>({id,name,kind,domain,source,volume,sla,x,y}));
const records=[
 ['LOT-284','Quality hold on line 3',1,0,18,18400,'Maya Chen','Inspection 836 flagged 42 drive units. A pending order relies on the same lot.','Keep all 42 units on hold and request inspection evidence.'],
 ['WO-108','Water leak in north wing',4,0,26,2400,'Eli Brooks','Two reports refer to the same riser. Building access is still unconfirmed.','Escalate to the duty lead and confirm access before assigning a visit.'],
 ['ORD-731','Shipment missing 18 units',0,1,38,8640,'Ana Ruiz','Order 731 needs 60 units. Only 42 have a confirmed allocation.','Check partial fulfillment options with the account owner.'],
 ['JOB-425','Technician window overlap',3,1,50,3600,'Liam Park','The East route overlaps an existing visit by 35 minutes.','Review alternate coverage with the shift dispatcher.'],
 ['LOT-271','Insufficient input stock',1,1,65,5800,'Maya Chen','12 of 60 units are already reserved for a priority lot.','Request a materials review before the next run.'],
 ['ORD-804','Address verification pending',0,2,85,2250,'Ana Ruiz','Order and account records show different delivery zones.','Reconcile the address with the account owner.'],
 ['WO-119','Access window not confirmed',4,2,110,950,'Eli Brooks','The contractor has a slot but no building access approval.','Check with the property coordinator.'],
 ['JOB-532','Route exceeds service window',3,2,137,1860,'Liam Park','Projected arrival is 17 minutes past the service deadline.','Evaluate the nearest qualified technician.'],
 ['LOT-288','Inspection record delayed',1,2,155,3100,'Maya Chen','No completed test record is attached to the line change.','Confirm the inspection record with quality.'],
 ['ORD-819','Return credit needs matching',0,2,198,1400,'Ana Ruiz','The return record references two different invoices.','Match the correct line before assigning a credit.'],
 ['WO-142','Preventive service due',4,3,235,0,'Eli Brooks','Quarterly air handler inspection is due today.','Confirm the service checklist.'],
 ['JOB-569','Generator maintenance review',2,3,308,0,'Noah Hill','An existing maintenance visit is scheduled this afternoon.','Check completion evidence after the visit.']
].map(([id,title,site,p,due,value,owner,why,next])=>({id,title,site,p,due,value,owner,why,next}));
makeBusiness(sites,records);
$('#company').firstChild.textContent=brand+' ';
const pri=['Critical','High','Medium','Low'],colors=['#fafafa','#c4c4c4','#929292','#676767'];
const money=n=>'$'+n.toLocaleString('en-US'),sum=a=>a.reduce((t,r)=>t+r.value,0),find=id=>records.find(r=>r.id===id);
const key='rkv-demo-v3'+(model?'-'+business+'-'+locationCount:'');let db={reviews:{},log:[],messages:[],archive:[]},memory=false;
let storedReviewState;
try{storedReviewState=localStorage.getItem(key);db=JSON.parse(storedReviewState)||db}catch{}
function save(){try{const value=JSON.stringify(db);localStorage.setItem(key,value);storedReviewState=value}catch{memory=true;$('.foot').textContent='Session only · No external actions'}}
const fmt=t=>new Date(t).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
const pages={overview:['Overview','overview'],queue:['Work queue','queue'],map:['Network','map'],agents:['Agent work','agents'],jobs:['Review tasks','jobs'],chart:['Analytics','chart'],history:['Activity log','history']};
const initial=new URLSearchParams(location.search);
let motion=initial.get('motion')!=='off';
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
let page=Object.hasOwn(pages,initial.get('page'))?initial.get('page'):'overview',site=sites.findIndex(s=>s.kind===initial.get('site')),mode='map',filter='All priorities',zoom=1,query='',expanded=page==='map',alarm,staged;
const now=()=>new Date().toISOString();
const scope=()=>site<0?'All sites':sites[site].name;
const completeEntry=e=>Array.isArray(e?.ids)&&e.ids.every(id=>find(id));
const visibleEntry=e=>completeEntry(e)&&(site<0||e.ids.every(id=>find(id).site===site));
const scoped=()=>records.filter(r=>site<0||r.site===site);

const match=(r,q)=>[r.id,r.title,r.owner,r.why,sites[r.site].name,sites[r.site].domain,pri[r.p]].join(' ').toLowerCase().includes(q.trim().toLowerCase());
const list=()=>scoped().filter(r=>filter==='All priorities'||pri[r.p]===filter).filter(r=>match(r,query));
const tag=r=>'<span class="pill '+pri[r.p]+'"><em></em>'+pri[r.p]+'</span>';
function btn(label,act,ic='',cls='btn'){return '<button class="'+cls+'" data-do="'+esc(act)+'">'+(ic?icon(ic,16):'')+esc(label)+'</button>'}
function sym(label,act,ic){return '<button title="'+label+'" aria-label="'+label+'" data-do="'+act+'">'+icon(ic,17)+'</button>'}
function rail(){$('#rail').innerHTML=Object.entries(pages).map(([k,[title,ic]])=>'<button data-do="go:'+k+'" '+(page===k?'aria-current="page"':'')+' aria-label="'+title+'" class="'+(page===k?'active':'')+'">'+icon(ic,21)+'</button>').join('')+'<div class="grow"></div>'+sym('Help','help','help')+sym('Preferences','settings','settings')}
function toast(s){$('#toast').textContent=s;$('#toast').style.display='block';clearTimeout(alarm);alarm=setTimeout(()=>$('#toast').style.display='none',2800)}
function modal(title,html){let d=$('#modal');d.innerHTML='<div class="panehead"><h2 id="modalTitle">'+esc(title)+'</h2><div class="grow"></div>'+sym('Close','dismiss','close')+'</div><div class="padded">'+html+'</div>';if(!d.open)d.showModal()}
const close=()=>{staged=null;$('#modal').close();};
const empty=t=>'<div class="padded muted">'+t+'</div>';
const netColor=s=>{const p=Math.min(...records.filter(r=>r.site===s.id).map(r=>r.p));return p===0?colors[0]:p===1?colors[1]:colors[3]};
function queues(rows,full=false){
 if(!rows.length)return empty('No records match this view.');
 return '<div class="scroll"><table><thead><tr><th>Exception</th><th>Priority</th><th class="sitecol">Location</th><th class="ownercol">Owner</th><th class="duecol">Due in</th><th>Exposure</th></tr></thead><tbody>'+rows.map(r=>'<tr tabindex="0" class="dataRow" data-do="record:'+r.id+'"><td class="primarycell">'+r.title+'<span class="id">'+r.id+(db.reviews[r.id]?' · '+db.reviews[r.id].state:'')+'</span></td><td>'+tag(r)+'</td><td class="sitecol">'+sites[r.site].name+'</td><td class="ownercol"><div class="person"><span class="initial">'+r.owner.split(' ').map(x=>x[0]).join('')+'</span>'+r.owner+'</div></td><td class="duecol">'+(r.due>=60?Math.floor(r.due/60)+'h ':'')+(r.due%60)+'m</td><td class="mono" style="font-size:.84rem">'+money(r.value)+'</td></tr>').join('')+'</tbody></table></div>'
}
function facility(s){return '<button class="listrow" data-do="site:'+s.id+'"><em style="color:'+netColor(s)+'"></em><div><strong>'+s.name+'</strong><small>'+s.domain+' · '+s.source+'</small></div><div class="grow"></div><span>'+records.filter(r=>r.site===s.id).length+' open</span>'+icon('right',16)+'</button>'}
function render(){
 rail();
 const url=new URL(location.href);
 if(page==='overview')url.searchParams.delete('page');else url.searchParams.set('page',page);
 if(page==='agents')url.searchParams.set('record',activeRecord().id);else url.searchParams.delete('record');
 if(site<0)url.searchParams.delete('site');else url.searchParams.set('site',sites[site].kind);
 if(motion)url.searchParams.delete('motion');else url.searchParams.set('motion','off');
 if(url.href!==location.href)history.replaceState(null,'',url);
 const scopeBtn=btn(scope(),'scope','pin');
 const extra=page==='overview'?btn('Agent work','go:agents','agents','btn primary'):btn('Shift brief','brief','jobs');
 let html='<div class="toolbar"><h1>'+(page==='overview'?(model?model.label+' overview':'Operations overview'):pages[page][0])+'</h1><div class="tools">'+scopeBtn+extra+(page==='overview'?sym('Shift brief','brief','jobs'):sym('Export current view','export','download'))+'</div></div>';
 if(page==='overview'||page==='chart')html+=metric();
 if(page==='overview'&&!expanded)html+='<div class="overviewGrid">';
 if(page==='map'||page==='overview')html+='<section class="panel"><div class="panehead"><h2>'+(model?model.title:site<0?'Operations network':sites[site].domain)+'</h2><span class="badge nofone">'+(site<0?sites.length+' sites':scoped().length+' open')+'</span><div class="grow"></div><div class="segment mapSwitch">'+btn('Map','mode:map','map',mode==='map'?'on':'')+btn('List','mode:list','columns',mode==='list'?'on':'')+'</div>'+sym(expanded?'Collapse network':'Expand network','expand','expand')+'</div>'+(mode==='map'?(model?processMap():network()):'<div class="siteList">'+sites.map(facility).join('')+'</div>')+'</section>';
 if(page==='overview'&&!expanded)html+=deadlinePlot()+'</div>';
 if(page==='overview'||page==='queue'||page==='map'){
 const all=page==='queue';
 html+='<section class="panel"><div class="panehead"><h2>'+(site<0?'Work queue':scope())+'</h2><span class="badge" id="count">'+(all?list():scoped()).length+'</span><div class="grow"></div>'+(site>=0?btn('Clear site','site:-1','','textbtn'):'')+(all?sym('Export list','export','download'):btn('View queue','all','','textbtn'))+'</div>';
 if(all)html+='<div class="padded row"><input type="search" style="flex:1;min-width:120px" name="queue-filter" autocomplete="off" id="filter" aria-label="Filter queue" value="'+esc(query)+'" placeholder="Find ID, owner or issue…"><select id="pri" aria-label="Priority">'+['All priorities',...pri].map(p=>'<option '+(filter===p?'selected':'')+'>'+p+'</option>').join('')+'</select></div>';
 html+='<div id="rows">'+queues(all?list():scoped().slice(0,5))+'</div></section>';
 }
 if(page==='agents')html+=agentView();
 if(page==='jobs'){
 let tasks=scoped().filter(r=>db.reviews[r.id]);
 html+='<div class="panel"><div class="panehead"><h2>Internal review tasks</h2><span class="badge">'+tasks.length+'</span></div><div class="padded muted">These local tasks track review work. Marking a review complete leaves its underlying business exception open.</div>'+(tasks.length?tasks.map(r=>'<button class="listrow" data-do="record:'+r.id+'"><span class="pill '+(db.reviews[r.id].state==='Reviewed'?'Done':'Medium')+'">'+db.reviews[r.id].state+'</span><div><strong>'+r.title+'</strong><small>'+r.id+' · '+r.owner+'</small></div><div class="grow"></div>'+icon('right')+'</button>').join(''):empty('No reviews here yet. Choose a record or ask Copilot to prepare a review.'))+'<div class="padded">'+btn('Open work queue','go:queue','queue')+'</div></div>'
 }
 if(page==='history'){
 const incomplete=!db.log.every(completeEntry);
 const warning=incomplete?'<p role="status" data-history-warning>Some activity cannot be shown because records are unavailable. Refresh records before exporting.</p>':'';
 html+='<div class="panel"><div class="panehead"><h2>Local audit trail</h2></div>'+warning+(db.log.filter(visibleEntry).map(e=>'<button class="listrow" data-do="log:'+db.log.indexOf(e)+'">'+icon('history')+'<div><strong>'+esc(e.title)+'</strong><small>'+new Date(e.at).toLocaleString()+' · '+e.ids.length+' record'+(e.ids.length===1?'':'s')+'</small></div><div class="grow"></div>'+icon('right')+'</button>').join('')||(incomplete?'':empty('No actions yet. Copilot reviews and handoffs will appear here.')))+'</div>';
 }
 if(page==='chart'){
 let a=site<0?sites:[sites[site]];
 html+='<div class="analyticsGrid">'+deadlinePlot()+breakdownPanel()+'</div><div class="panel"><div class="panehead"><h2>Site performance</h2></div><div class="scroll"><table><thead><tr><th>Site</th><th>Orders</th><th>On time</th><th>Review tasks</th></tr></thead><tbody>'+a.map(s=>'<tr class="dataRow" tabindex="0" data-do="site:'+s.id+'"><td>'+s.name+'</td><td>'+s.volume+'</td><td>'+s.sla+'%</td><td>'+records.filter(r=>db.reviews[r.id]&&r.site===s.id).length+'</td></tr>').join('')+'</tbody></table></div></div>'
 }
 $('#main').innerHTML=html;
 if($('#casePick'))$('#casePick').onchange=e=>chosenAgent(e.target.value);
 $('#ctx').innerHTML=icon('pin',14)+scope();
 $('#suggestions').innerHTML=btn('Critical issues','ask:Show critical issues')+btn('Handoff','ask:Prepare a shift handoff')+btn('Chart exposure','ask:Chart exposure by site');
 if($('#filter')){$('#filter').oninput=e=>{query=e.target.value;$('#rows').innerHTML=queues(list());$('#count').textContent=list().length};$('#pri').onchange=e=>{filter=e.target.value;render()}}
}
function go(k){pendingCheck=null;close();page=k;expanded=k==='map';zoom=1;filter='All priorities';query='';render();$('#main').scrollTop=0;if(innerWidth<=1130)document.body.classList.add('hidechat')}
function chooseSite(n){site=Number(n);go('overview');if(site>=0){mode='map';render()}toast('Scope · '+scope())}
function kv(pairs){return '<div class="kv">'+pairs.map(([a,b])=>'<div>'+esc(a)+'</div><div>'+esc(b)+'</div>').join('')+'</div>'}
function record(r){
 const t=db.reviews[r.id];
 modal(r.id+' · '+sites[r.site].name,tag(r)+'<h2 style="margin:12px 0">'+r.title+'</h2><p>'+r.why+'</p>'+kv([['Source',sites[r.site].source],['Workflow',sites[r.site].domain],['Owner',r.owner],['Due in',r.due+' minutes'],['Value at risk',money(r.value)],['Review',t?t.state:'Unassigned']])+'<p class="muted">Recommended next step</p><p style="margin:5px 0 18px">'+r.next+'</p><div class="row">'+(!t?btn('Create review','stage:'+r.id,'plus','btn primary'):t.state==='Queued'?btn('Mark reviewed','done:'+r.id,'check','btn primary'):btn('Reopen review','reopen:'+r.id,'history'))+btn('Agent work','agent:'+r.id,'agents')+btn('Ask Copilot','explain:'+r.id,'spark')+'</div>')
}
function log(title,rs){db.log.unshift({title,ids:rs.map(r=>r.id),at:now()});save()}
function stage(ids){
 staged=null;
 if(!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!find(id))){
  modal('Evidence unavailable','<p>Refresh the records and prepare a new review.</p>');return
 }
 if(site>=0&&ids.some(id=>find(id)?.site!==site)){modal('Scope has changed','<p>This proposal contains records outside the selected site. Return to All sites and check the records before continuing.</p><div class="padded">'+btn('Choose site','scope','pin')+'</div>');return}
 let rs=ids.map(find);
 if(rs.some(r=>db.reviews[r.id])){close();toast('Prepare a new selection for review.');return}
 if(!rs.length){close();toast('These records already have reviews.');return}
 staged={site,ids:rs.map(r=>r.id),evidence:JSON.stringify(rs)};
 modal('Review proposed work','<p>Create '+rs.length+' internal review task'+(rs.length===1?'':'s')+' in this demo? Each task will be assigned to the record owner.</p>'+cards(rs)+'<p class="muted" style="margin:14px 0">This changes the local queue only. Nobody will be contacted and no orders, visits or stock will change.</p><div class="row">'+btn('Confirm '+rs.length+' review'+(rs.length===1?'':'s'),'confirm','check','btn primary')+btn('Cancel','dismiss')+'</div>')
}
function confirm(){
 const preview=staged;staged=null;close();if(!preview)return;
 if(memory)return commitReview(preview);
 if(!navigator.locks){
  modal('Review unavailable','<p>This browser cannot coordinate local review confirmations.</p>');return
 }
 return navigator.locks.request(key+':reviews',()=>commitReview(preview)).catch(()=>{
  modal('Review unavailable','<p>Reload before confirming this review.</p>')
 });
}
function commitReview(preview){
 if(!memory){
  try{
   if(localStorage.getItem(key)!==storedReviewState){
    modal('Review expired','<p>Another tab changed this workspace. Reload before confirming.</p>');return
   }
  }catch{
   modal('Storage unavailable','<p>Reload before confirming this review.</p>');return
  }
 }
 const rs=preview.ids.map(find);
 if(site!==preview.site||rs.some(r=>!r||db.reviews[r.id]||(site>=0&&r.site!==site))||
    JSON.stringify(rs)!==preview.evidence){
  modal('Review expired','<p>Scope or evidence changed. Prepare a new review.</p>');return
 }
 for(const r of rs)db.reviews[r.id]={state:'Queued',at:now()};
 log('Review tasks created',rs);push('reply','Created '+rs.length+' local review task'+(rs.length===1?'':'s')+' for '+rs.map(r=>r.id).join(', ')+'. No external changes were made.',[],[['View tasks','go:jobs']]);render();toast('Review queue updated')
}
function cards(rs){return rs.length?'<div class="block">'+rs.map(r=>'<button class="item" data-do="record:'+r.id+'"><em style="color:'+colors[r.p]+'"></em><span>'+esc(r.title)+'<small>'+r.id+' · '+money(r.value)+' at risk</small></span>'+icon('right',15)+'</button>').join('')+'</div>':''}
function labelFor(rs){
 const selected=new Set(rs.map(r=>r.site));
 if(selected.size===sites.length)return 'All sites';
 if(selected.size===1)return sites[[...selected][0]].name;
 return selected.size+' sites'
}
function brief(rs=scoped()){
 const text=['SHIFT HANDOFF · '+brand.toUpperCase(),'Synthetic data · Day shift · '+labelFor(rs),rs.length+' open exceptions · '+money(sum(rs))+' exposure',...rs.map(r=>'\n'+r.id+' · '+pri[r.p]+' · '+r.owner+' · '+r.due+' min\n'+r.title+' — '+r.next+'\nReview — '+(db.reviews[r.id]?.state||'Pending'))].join('\n');
 modal('Shift handoff','<div class="row">'+btn('Save to activity','savebrief:'+rs.map(r=>r.id).join(','),'check','btn primary')+btn('Download brief','dlbrief','download')+'</div><div id="brieftext" style="white-space:pre-line;margin-top:20px;font-size:.92rem">'+esc(text)+'</div>')
}
function download(n,c,type='text/plain'){let a=document.createElement('a');a.href=URL.createObjectURL(new Blob([c],{type}));a.download=n;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000)}
function exportRows(rs){let data=['ID,Exception,Location,Priority,Owner,Due minutes,Exposure USD,Review status',...rs.map(r=>[r.id,r.title,sites[r.site].name,pri[r.p],r.owner,r.due,r.value,db.reviews[r.id]?.state||'Pending'].map(v=>'"'+String(v).replaceAll('"','""')+'"').join(','))];download('RKV-exceptions.csv',data.join('\r\n'),'text/csv');toast('CSV prepared · '+rs.length+' records')}
function showChat(){document.body.classList.remove('hidechat');$('#conversation').scrollTop=$('#conversation').scrollHeight}
function push(who,text,rs=[],actions=[],info='',chart=null){db.messages.push({who,text,ids:rs.map(r=>r.id),actions,at:now(),info,chart});save();chat(true)}
function plot(data){
 const max=Math.max(...data.map(row=>row.n),1);
 return '<div class="block chartblock">'+data.map(({name,n,label,ids})=>'<button data-do="results:'+esc(ids)+'"><span>'+esc(name)+'</span><b>'+esc(label)+'</b><div class="bartrack"><div style="width:'+Math.round(n/max*100)+'%"></div></div></button>').join('')+'</div>'
}
function chat(end=false){
 const box=$('#conversation');
 box.innerHTML='<div class="timestamp">Day shift · Synthetic workspace</div>'+db.messages.map(m=>m.who==='user'?'<div class="user">'+esc(m.text)+'</div>':'<div class="reply"><div class="by"><svg width="17" height="17" viewBox="-4 -4 108 108" fill="currentColor" aria-hidden="true"><use href="#rkv-symbol"/></svg>Copilot</div>'+(m.info?'<div class="detail">'+icon('check',14)+esc(m.info)+'</div>':'')+'<p>'+esc(m.text)+'</p>'+(m.chart?plot(m.chart):cards(m.ids.map(find).filter(Boolean)))+(m.actions.length?'<div class="actions">'+m.actions.map(([t,a],i)=>btn(t,a,a.startsWith('stage')?'jobs':null,i?'btn':'btn primary')).join('')+'</div>':'')+'</div>').join('');
 if(end)box.scrollTop=box.scrollHeight
}
function welcome(){if(!db.messages.length){push('user','What needs my attention this shift?');summary(scoped());$('#conversation').scrollTop=0}else chat(true)}
function summary(rs){
 const top=rs.filter(r=>!r.p),prio=top.length?top:rs.slice(0,2);
 const todo=prio.filter(r=>!db.reviews[r.id]);
 const text=top.length?top.length+' critical '+(top.length===1?'issue puts ':'issues put ')+money(sum(top))+' at risk. '+top[0].owner.split(' ')[0]+' has the first deadline in '+top[0].due+' minutes.':rs.length?'No critical issues here. The next priority is '+rs[0].title.toLowerCase()+'.':'No exceptions in this view.';
 push('reply',text+(prio.length>3?' Showing the first 3 of '+prio.length+'.':''),prio.slice(0,3),todo.length?[['Prepare '+todo.length+' review'+(todo.length===1?'':'s'),'stage:'+todo.map(r=>r.id).join(',')]]:[['View queue','go:queue']],rs.length+' exceptions checked · '+scope())
}
function ask(value){
 const q=value.trim();if(!q)return;close();showChat();push('user',q);$('#prompt').value='';
 const s=q.toLowerCase(),loc=sites.find(o=>s.includes(o.name.toLowerCase())||(!model&&s.includes(o.kind)));
 if(loc||/all sites|all locations/.test(s)){site=loc?loc.id:-1;render()}
 let rs=scoped();
 const tokens=s.match(/\b(?:lot|wo|job|ord)-\d+\b/g)||[];
 const ids=records.filter(r=>tokens.includes(r.id.toLowerCase()));
 if(tokens.some(t=>!find(t.toUpperCase())))return push('reply','Unknown record ID. Check the work queue and try again.');
 if(ids.length){
 if(site>=0&&ids.some(r=>r.site!==site))return push('reply','That ID belongs to a different site. Change scope before opening it.',[],[['Choose site','scope']]);
 rs=ids;
 }else if(/\b(?:LOT|WO|JOB|ORD)-\d+\b/i.test(s))return push('reply','That record ID is not in the synthetic dataset. Check the work queue for a valid ID.');
 const domain=['manufacturing','property','commerce','field service'].find(d=>s.includes(d));if(domain)rs=rs.filter(r=>sites[r.site].domain.toLowerCase()===domain);
 const pr=pri.find(p=>new RegExp('\\b'+p.toLowerCase()+'\\b').test(s));if(pr)rs=rs.filter(r=>pri[r.p]===pr);
 if(/\b(send|email|ship|release|purchase|delete|refund|pay|deploy|text|dispatch a)\b/.test(s))return push('reply','External actions are off in this demo. I can prepare an internal review for the responsible owner instead.',[],[['Preview reviews','stage:'+rs.map(r=>r.id).join(',')]]);
 const people=rs.filter(r=>s.includes(r.owner.split(' ')[0].toLowerCase()));if(people.length)rs=people;
 if(!rs.length)return push('reply','No matching records in this scope. Select a different site or use All sites.',[],[['Choose site','scope']]);
 if(/agent work|run checks|run agents|inspect case/.test(s)){const first=rs.find(r=>!r.p)||rs[0];push('reply','Open the decision trace for '+first.id+' to check its evidence and propose a review.',[first],[['Open agent work','agent:'+first.id]]);return}
 if(/handoff|hand.off|brief|report|summary for/.test(s))return push('reply','I prepared a shift handoff covering '+rs.length+' exceptions and '+money(sum(rs))+' of exposure. It includes owners, deadlines and next steps.',[],[['Open handoff','brief:'+rs.map(r=>r.id).join(',')]]);
 if(/export|csv|download/.test(s))return push('reply','The export contains '+rs.length+' rows from '+labelFor(rs)+'.',[],[['Download CSV','csv:'+rs.map(r=>r.id).join(',')]]);
 if(/\b(create|queue|prepare|assign|open|start|make|add|draft|escalate)\b/.test(s)&&/review|tasks?|tickets?|escalate/.test(s)){
 if(/\b(them|these|both|those)\b/.test(s)&&!pr&&!ids.length&&!loc){const context=db.messages.slice(0,-1).reverse().find(m=>m.who==='reply'&&m.ids.length);if(context)rs=rs.filter(r=>context.ids.includes(r.id))}
 let pending=rs.filter(r=>!db.reviews[r.id]);
 return push('reply',pending.length?'I found '+pending.length+' records without a review. '+(pending.length>3?'Showing the first 3. ':'')+'Check all assignments in the preview.':'No new reviews are needed for this selection.',pending.slice(0,3),pending.length?[['Preview '+pending.length+' tasks','stage:'+pending.map(r=>r.id).join(',')]]:[['View tasks','go:jobs']])
 }
 if(/chart|graph|visuali[sz]e|break.?down|compare|group by|rank|sort by/.test(s)){
 const by=/owner|person|employee|staff/.test(s)?'owner':/priority|severity/.test(s)?'priority':/workflow|sector|domain|industry/.test(s)?'workflow':'site';
 const count=/count|how many|number of/.test(s)||(/exceptions|issues|incidents/.test(s)&&!/value|exposure|cost|amount|risk/.test(s));
 const groups=new Map();
 for(let r of rs){let name=by==='owner'?r.owner:by==='priority'?pri[r.p]:by==='workflow'?sites[r.site].domain:sites[r.site].name;if(!groups.has(name))groups.set(name,[]);groups.get(name).push(r)}
 const data=[...groups].map(([name,items])=>{let n=count?items.length:sum(items);return {name,n,label:count?String(n):money(n),ids:items.map(r=>r.id).join(',')}}).sort((a,b)=>b.n-a.n);
 if(!data.length)return push('reply','No records match this breakdown.');
 return push('reply',(count?'Exception count':'Estimated exposure')+' by '+by+'. Select a bar to inspect the records.',rs,[['Export records','csv:'+rs.map(r=>r.id).join(',')]],rs.length+' exceptions · '+labelFor(rs),data)
 }
 if(/exposure|value|revenue|money|total|cost|risk|financial/.test(s)){
 let top=[...rs].sort((a,b)=>b.value-a.value);return push('reply',money(sum(rs))+' in estimated exposure across '+rs.length+' open exceptions.'+(top.length?' The largest is '+top[0].id+' at '+money(top[0].value)+'.':''),top.slice(0,2),[['View analytics','go:chart']])}
 if(ids.length||/why|explain|details|cause/.test(s)){let r=rs[0];return push('reply',r?r.id+' · '+r.owner+'\n'+r.why+'\n\n'+r.next:'No matching records.',r?[r]:[],r&&!db.reviews[r.id]?[['Prepare review','stage:'+r.id]]:[])}
 if(/help|can you do|commands/.test(s))return push('reply','Try “Show high priority issues”, “Explain LOT-284”, “Prepare reviews for critical issues”, “Create a handoff” or “Export a CSV”. I use local rules and synthetic records.');
 if(/attention|prioritiz|summary|focus|important|what.s next/.test(s))return summary(rs);
 if(loc||domain||pr||people.length||/exception|show|list|issue|urgent|today|orders|status/.test(s))return push('reply',rs.length+' matching exceptions · '+money(sum(rs))+' at risk.',rs.slice(0,5),rs.length?[['Show matching records','results:'+rs.map(r=>r.id).join(',')]]:[]);
 return push('reply','I couldn’t match that to a local command. Ask for a record by ID, an exposure breakdown, a shift handoff, a review task or a CSV export.',[],[['See commands','help']])
}
function act(raw){
 const [k,v]=raw.split(':');
 const grouped=['brief','savebrief','csv','results'].includes(k);
 const selected=grouped&&v?v.split(',').map(find):null;
 const staleHistory=(k==='log'&&!visibleEntry(db.log[Number(v)]))||
  (k==='export'&&page==='history'&&!db.log.every(completeEntry));
 const missingBrief=k==='savebrief'&&(!$('#modal').open||!$('#brieftext')||
  $('#modal [data-do^="savebrief:"]')?.dataset.do!==raw);
 if(staleHistory||missingBrief||(k==='help'&&!scoped().length)||(selected&&selected.some(r=>!r))||(['record','explain'].includes(k)&&!find(v))){
  modal('Evidence unavailable','<p>Refresh the records and try again.</p>');return
 }
 const group=()=>selected??scoped();
 if(['agent','inspect','approve','business','station','preset','custom'].includes(k))return agentEvent(k,v);
 if(k==='go')return go(v);
 if(k==='period'){duration=Number(v);render();$('[data-do="period:'+v+'"]').focus({preventScroll:true});return}
 if(k==='break'){breakdown=v;render();$('[data-do="break:'+v+'"]').focus({preventScroll:true});return}
 if(k==='priority'){go('queue');filter=pri[Number(v)];render();return}
 if(k==='buckets'){modal('Due within '+timeLabel(duration),'<p>Estimated exposure builds as each deadline arrives. Select a record to inspect its owner and supporting evidence.</p>'+cards(bucket(duration)));return}
 if(k==='mode'){mode=v;render();$('[data-do="mode:'+v+'"]')?.focus({preventScroll:true})}
 if(k==='motion'){motion=!motion;render();$('[data-do="motion"]')?.focus({preventScroll:true})}
 if(k==='chat'){if(document.body.classList.contains('hidechat')){showChat();$('#prompt').focus()}else{document.body.classList.add('hidechat');$('.floating').focus()}}
 if(k==='site')chooseSite(v);
 if(k==='all')go('queue');
 if(k==='plus'||k==='minus'||k==='fit'){zoom=k==='fit'?1:Math.max(.7,Math.min(1.7,zoom+(k==='plus'?.15:-.15)));$('.surface').style.transform='scale('+zoom+')'}
 if(k==='expand'){expanded=!expanded;mode='map';render();$('.map').parentElement.scrollIntoView({block:'nearest'})}
 if(k==='search'){
 modal('Search operations','<input class="query" id="lookup" name="lookup" autocomplete="off" autofocus type="search" placeholder="Search IDs, people, issues or sites…" aria-label="Search"><div id="found"></div>');
 const show=()=>{let rows=records.filter(r=>match(r,$('#lookup').value));$('#found').innerHTML=rows.length?cards(rows):empty('No matches.')};$('#lookup').oninput=show;show();$('#lookup').focus()
 }
 if(k==='alerts')modal('Critical alerts',cards(records.filter(r=>!r.p))+'<div class="row" style="margin-top:18px">'+btn('See activity','go:history','history')+'</div>');
 if(k==='record'){const r=find(v);if(site>=0&&site!==r.site){site=r.site;render()}record(r)}
 if(k==='explain'){if(site>=0&&find(v).site!==site){site=find(v).site;render()}ask('Explain '+v)}
 if(k==='confirm')confirm();
 if(k==='stage')stage(v?v.split(','):[]);
 if(k==='exposure')modal('Value at risk','<p>'+money(sum(scoped()))+' in estimated exposure across '+scoped().length+' exceptions. The value is associated with each open record. It is neither realized loss nor guaranteed savings.</p>'+cards([...scoped()].sort((a,b)=>b.value-a.value).slice(0,4)));
 if(k==='scope')modal('Site scope','<div class="muted">'+brand+' · Applies to the dashboard and new Copilot requests.</div>'+btn('All sites','site:-1','overview','listrow')+sites.map(facility).join(''));
 if(k==='export'){
 if(page==='agents'){const r=activeRecord();return download('RKV-'+r.id+'.json',JSON.stringify({synthetic:true,record:r,run:db.runs?.[r.id]||null,review:db.reviews[r.id]||null},null,2),'application/json')}
 if(page==='history'){download('RKV-activity.json',JSON.stringify(db.log.filter(visibleEntry),null,2),'application/json');return}
 exportRows(page==='queue'?list():page==='jobs'?scoped().filter(r=>db.reviews[r.id]):scoped())
 }
 if(k==='done'||k==='reopen'){const r=find(v);if(db.reviews[v]){db.reviews[v].state=k==='done'?'Reviewed':'Queued';log('Review '+(k==='done'?'completed':'reopened')+' · '+v,[r]);close();render();toast('Review updated · exception stays open')}}
 if(k==='log'){let e=db.log[Number(v)];modal(e.title,esc(new Date(e.at).toLocaleString())+cards(e.ids.map(find))+(e.brief?'<p style="white-space:pre-line;margin-top:15px">'+esc(e.brief)+'</p>':''))}
 if(k==='brief')brief(group());
 if(k==='savebrief'){let b=$('#brieftext').textContent;log('Shift handoff saved',group());db.log[0].brief=b;save();close();render();toast('Handoff saved in Activity')}
 if(k==='dlbrief')download(brand.replaceAll(' ','-')+'-handoff.txt',$('#brieftext').textContent);
 if(k==='ask')ask(v);
 if(k==='csv')exportRows(group());
 if(k==='results')modal('Matching records',cards(group()));
 if(k==='dismiss')close();
 if(k==='new'){if(db.messages.length)db.archive.unshift(db.messages);db.messages=[];save();chat();$('#prompt').focus()}
 if(k==='history')modal('Conversations',db.archive.length?db.archive.map((a,i)=>btn((a.find(m=>m.who==='user')?.text||'Chat').substring(0,54),'restore:'+i,'history','listrow')).join(''):empty('No previous chats yet. Start a new conversation to save this one here.'));
 if(k==='restore'){let m=db.archive.splice(+v,1)[0];if(db.messages.length)db.archive.unshift(db.messages);db.messages=m;close();save();chat(true)}
 if(k==='settings')modal('Workspace preferences','<h2>'+brand+'</h2>'+kv([['Profile','KR · Operations lead'],['Environment','Synthetic data'],['Storage',memory?'Session only':'This browser'],['Assistant','Local commands'],['External actions','Disabled']])+'<div class="stack">'+btn('Business examples','business','overview')+btn('Choose site','scope','pin')+btn('Reset local demo','reset','history')+'</div>');
 if(k==='reset')modal('Reset local demo?','<p>Remove this browser’s review tasks, chats and local activity, then reload the original synthetic data.</p><div class="row" style="margin-top:16px">'+btn('Reset demo','wipe','','btn primary')+btn('Cancel','dismiss')+'</div>');
 if(k==='wipe'){db={reviews:{},log:[],messages:[],archive:[]};site=-1;mode='map';go('overview');welcome();save()}
 if(k==='help')modal('Using RKV Operations','<div class="stack"><p>Select a site on the network to focus the queue. Open a record to trace its cause, owner and recommended next step.</p><p>Copilot runs local commands on fictional data. Confirm a proposal to add tasks to the review queue. Nothing is sent outside this browser.</p>'+['Show critical issues','Explain '+scoped()[0].id,'Prepare reviews for critical issues','Prepare a shift handoff','Export CSV'].map(t=>btn(t,'ask:'+t,'spark')).join('')+'<small>Use Ctrl or ⌘ + K to search. The chart adds up exposure by deadline. Select a point to see its record.</small></div>')
}
document.addEventListener('click',e=>{let el=e.target.closest('[data-do]');if(el)act(el.dataset.do)});
document.addEventListener('keydown',e=>{
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();act('search');return}
 if(e.key==='Escape'&&!$('#modal').open&&innerWidth<=1130)document.body.classList.add('hidechat');
 if((e.key==='Enter'||e.key===' ')&&e.target.matches('tr[data-do],g[data-do]')){e.preventDefault();act(e.target.dataset.do)}
});
$('#ask').onsubmit=e=>{e.preventDefault();ask($('#prompt').value)};
$('#prompt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#ask').requestSubmit()}};
$('#modal').addEventListener('click',e=>{if(e.target===$('#modal')){let r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()}});
$('#modal').addEventListener('cancel',()=>{staged=null;});
let compact=matchMedia('(max-width:1130px)');function breakpoint(){document.body.classList.toggle('hidechat',compact.matches);render()}compact.addEventListener('change',breakpoint);matchMedia('(max-width:659px)').addEventListener('change',render);reduceMotion.addEventListener('change',render);breakpoint();welcome();
