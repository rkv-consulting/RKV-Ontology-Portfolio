'use strict';
// Only the packaged datasets enter the DOM. Imported records are handled by the CLI alone.
const $=id=>document.getElementById(id), set=(id,s)=>$(id).textContent=s, html=(id,s)=>$(id).innerHTML=s;
const fmt=new Intl.NumberFormat('en-US'), dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const n=x=>fmt.format(x),money=x=>dollars.format(x/100), pct=f=>(100*f).toFixed(2)+'%';
const metric=(t,v,h)=>'<div><small>'+t+'</small><strong>'+v+'</strong><small>'+h+'</small></div>';
const line=(t,x)=>'<div class="calc"><span>'+t+'</span><b>'+x+'</b></div>';
let sector,p,d,r,batch,chosen,page=0,ledger=new Map();
const fields=['hours','risk','recovery','margin','cost','capacity'];
for(const [key,profile] of Object.entries(Impact.profiles))$('sector').add(new Option(profile.title,key));
function reset(){
 const def=Impact.defaults($('sector').value);
 for(const key of fields)$(key).value=String(def[key]);
 $('filter').value='all';compute();
}
function clean(id,fallback){
 const el=$(id);const v=el.value===''?fallback:Math.round(Number(el.value));
 const normalized=Math.max(0,Math.min(Number(el.max),Number.isFinite(v)?v:fallback));
 el.value=String(normalized);return normalized
}
function compute(){
 const s=$('sector').value, f=Impact.profiles[s], size=Number($('size').value);
 const initial=Impact.defaults(s);
 p=Object.fromEntries(fields.map(k=>[k,clean(k,initial[k])]));
 if(!d||sector!==s||d.delay!==p.hours||d.total!==size)d=Impact.fixture(s,size,42,p.hours);
 sector=s;r=Impact.plan(d,p);batch=Impact.taskBatch(d,r);
 chosen=new Set(r.selected.map(g=>g.customer));page=0;ledger.clear();set('receipt','');
 set('heading',f.incident);set('intro',f.node+' is delayed by '+p.hours+' hours. Find customers whose '+f.unit+' cross a deadline and decide which cases to review first.');
 set('tag','R1 · '+f.node);
 html('metrics',metric('Newly late '+f.unit,n(d.affected),'Out of '+n(d.total)+' records')+metric('Distinct customers',n(d.impacted.length),n(r.existing)+' already have tickets')+metric('Revenue exposed',money(d.exposure),'Full affected value')+metric('Est. extra revenue loss',money(r.atRisk),'Before new action · '+p.risk+'% assumed'));
 set('path',f.source+' → '+f.node+' → open '+f.unit+' → customers. An item due exactly at the revised time still counts as on time.');
 const parts=[['Other resources',d.unrelated,'#ccd9e2'],['Closed or cancelled',d.closed,'#74889b'],['Already late',d.prelate,'#846eac'],['Still on time',d.safe,'#339380'],['Newly late',d.affected,'#df7933']];
 html('parts',parts.map(([l,x,c])=>'<i style="width:'+100*x/d.total+'%;background:'+c+'"></i>').join(''));
 html('legend',parts.map(([l,x,c])=>'<div><small><b style="background:'+c+'"></b>'+l+'</small><span>'+n(x)+'</span></div>').join(''));
 const k=r.selected.length;
 set('reason',n(r.eligible)+' customers have no existing ticket and a positive estimated return. With room for '+n(p.capacity)+', the proposal includes '+n(k)+' customers ranked by expected net benefit.');
 const bar=(name,amount,c)=>line(name,money(amount))+'<div class="track"><i style="width:'+(r.atRisk?100*amount/r.atRisk:0)+'%;background:'+c+'"></i></div>';
 html('compareBars',bar('Expected revenue loss without new tasks',r.atRisk,'#b76028')+bar('Expected revenue loss after response',r.remaining,'#267e70'));
 set('math',money(r.selectedExposure)+' selected revenue × '+p.risk+'% extra loss × '+p.recovery+'% recovery = '+money(r.saved)+' expected revenue retained. Multiply by '+p.margin+'% contribution margin and subtract '+money(r.cost)+' response cost.');
 const required=r.selectedExposure*(p.risk/100)*(p.margin/100);
 html('result','<div class="eye">Est. net benefit</div><strong class="good">'+money(r.net)+'</strong><small>'+(required?'This batch breaks even at '+(100*r.cost/required).toFixed(2)+'% recovery.':'No new tasks qualify under these assumptions.')+'</small>');
 html('calc',line('Revenue retained',money(r.saved))+line('Contribution retained',money(r.contribution))+line('Response cost',money(r.cost))+line('If recovery fails',money(-r.cost||0)));
 set('queue',n(k)+' proposed tasks');set('move',f.owner+' · '+f.move+'.');set('proof','Later verification · '+f.proof+'.');
 $('approve').disabled=$('export').disabled=!k;set('approve','Simulate approval');$('exportAll').disabled=!d.affected;
 set('unit',f.unit[0].toUpperCase()+f.unit.slice(1));drawTable()
}
function drawTable(){
 const source=$('filter').value==='selected'?r.selected:$('filter').value==='existing'?d.impacted.filter(g=>g.ticket):d.impacted;
 const start=page*8,end=Math.min(start+8,source.length);
 html('items',source.slice(start,end).map(g=>{
   const est=g.exposure*p.risk*p.recovery*p.margin/1e6-p.cost*100;
   const status=g.ticket?'Existing':chosen.has(g.customer)?ledger.has(g.customer)?'Simulated':'Proposed':est<=1e-7?'Skip':'Waitlist';
   const evidence=g.items.map(i=>'<small>'+i.id+' · '+money(i.amount)+'<br>Plan '+i.planned+'h · Due '+i.due+'h · Late '+i.late+'h</small>').join('');
   return '<tr><td><details><summary>'+g.customer+'</summary>'+evidence+'</details></td><td>'+g.count+'</td><td>'+money(g.exposure)+'</td><td>'+(g.ticket?'—':money(est))+'</td><td class="'+(chosen.has(g.customer)?'good':'')+'">'+status+'</td></tr>'
 }).join('')||'<tr><td colspan="5">No matching customers</td></tr>');
 set('shown',source.length?n(start+1)+'–'+n(end)+' of '+n(source.length):'0 customers');
 $('prev').disabled=page===0;$('next').disabled=end>=source.length
}
function approve(){
 let created=0;
 for(const task of batch.tasks)if(!ledger.has(task.customer)){ledger.set(task.customer,JSON.stringify(task));created++}
 const verified=batch.tasks.filter(t=>ledger.get(t.customer)===JSON.stringify(t)).length;
 set('receipt',created+' created · '+(batch.tasks.length-created)+' already present · '+verified+' checked in this page. No real work was dispatched.');
 set('approve','Replay same batch');drawTable()
}
function download(name,obj){
 const a=document.createElement('a');a.download=name+'.json';
 const url=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));a.href=url;
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)
}
function records(){
 const q=replay(REPORT,clean('limit',240));
 set('flightStats',q.above+' above threshold  ·  '+q.at+' exactly at threshold  ·  '+q.below+' below threshold');
 html('flights',q.exceeded.map(t=>'<tr><td>'+t.flight_date+'</td><td>'+t.marketing_carrier+' '+t.flight_number+'</td><td>'+t.origin+' → '+t.destination+'</td><td>'+t.delay_airport+'</td><td>'+t.delay_minutes+'</td><td>'+(t.delay_minutes-q.limit)+'</td></tr>').join('')||'<tr><td colspan="6">No flights exceed the threshold.</td></tr>')
}
function publicData(){
 const m=Impact.publicTotals(DOT),rank=$('rank').value,rows=m[rank],value=x=>rank==='byRate'?x.affected/x.total:x.affected;
 html('pubmetrics',metric('Scheduled operations',n(m.total),'12 reporting airlines')+metric('Cancellations',n(m.affected),'Domestic flights')+metric('Weighted rate',pct(m.rate),'All carriers combined'));
 set('leader',rows[0].entity+(rank==='byCount'?' has the most cancellations':' has the highest rate'));
 html('air',rows.map(x=>'<tr><td>'+x.entity+'</td><td>'+n(x.total)+'</td><td>'+n(x.affected)+'</td><td>'+pct(x.affected/x.total)+'</td><td><div class="track"><i style="width:'+100*value(x)/value(rows[0])+'%"></i></div></td></tr>').join(''));records()
}
function tab(real){
 $('public').hidden=!real;$('sim').hidden=real;$('simTab').setAttribute('aria-pressed',String(!real));$('realTab').setAttribute('aria-pressed',String(real));
 if(real)publicData()
}
$('realTab').onclick=()=>tab(true);$('simTab').onclick=()=>tab(false);$('rank').onchange=publicData;$('limit').onchange=records;
$('sector').onchange=reset;
for(const k of [...fields,'size']){$(k).onchange=compute;if(k!=='size')$(k).onkeydown=e=>{if(e.key==='Enter')$(k).blur()}}
$('limit').onkeydown=e=>{if(e.key==='Enter')$('limit').blur()};
$('reset').onclick=()=>{$('sector').value='commerce';$('size').value='10000';reset()};
$('filter').onchange=()=>{page=0;drawTable()};$('prev').onclick=()=>{page--;drawTable()};$('next').onclick=()=>{page++;drawTable()};
$('approve').onclick=approve;$('export').onclick=()=>download('tasks',batch);
$('exportAll').onclick=()=>download('affected',{incident:d.incident,synthetic:true,assumptions:p,resource:d.resource,customers:d.impacted});reset();
