'use strict';
const $=id=>document.getElementById(id),tabs=[...document.querySelectorAll('#tabs button')];
const fmt=n=>n.toLocaleString('en-US'),label=s=>s.toLowerCase().replaceAll(/[-_]/g,' ').replace(/^./,c=>c.toUpperCase());
const stories={
 routine:['Routine shift','Trace the normal flow from incoming records to a reconciled queue.'],
 shortage:['Resource shortage','Check which requests can proceed and which must wait when resources are scarce.'],
 'owner-change':['Ownership change','Check that outdated assignments cannot authorize a new action.'],
 'partial-conflict':['Conflicting records','Separate contested records from work that can still proceed.'],
 'crash-after-send':['Interrupted delivery','Stop after sending, then read the receipt before retrying. Check for duplicate effects.']
};
const domains={commerce:'Orders → inventory → reconciliation','field-service':'Visits → schedules → dispatch',property:'Requests → access → escalation',manufacturing:'Lots → quality → allocation'};
const line=(k,v)=>'<div class="line"><span>'+k+'</span><b>'+v+'</b></div>';
const pair=(a,b)=>'<div class="grid"><article>'+a+'</article><article>'+b+'</article></div>';
let cases=[],index=0,result=null;
function view(i){
 const t=cases[index],r=result;
 tabs.forEach((b,k)=>{b.disabled=k>0&&!r;b.setAttribute('aria-pressed',String(i===k))});
 let body;
 if(!i)body=pair('<div class="eyebrow">Incoming records</div><div class="big">'+fmt(t.records)+'</div><h2>'+domains[t.domain]+'</h2><p>'+stories[t.scenario][1]+'</p>',
 '<h2>Run parameters</h2>'+line('Sites',t.sites)+line('Seed',t.seed)+line('Source','Synthetic shift')+line('Comparison','Four reference runs')+line('External writes','Disabled'));
 if(i===1){
 const bars=Object.entries(r.actions).sort((a,b)=>b[1]-a[1]).map(([k,n])=>'<div class="row">'+line(label(k),fmt(n))+'<div class="track"><i style="width:'+100*n/t.records+'%"></i></div></div>').join('');
 body=pair('<h2>Business decisions</h2>'+bars,'<div class="eyebrow">Queue exceptions</div><div class="big">'+fmt(r.shift.exceptions)+'</div>'+line('Internal receipts',fmt(r.shift.receipts))+line('On hold',fmt(r.shift.holds))+line('Stale',fmt(r.shift.stale)));
 }
 if(i===2)body=pair('<div class="eyebrow">Diagnostic result</div><div class="big accent">Matched</div><h2>'+fmt(t.records)+' records checked</h2><p>Queue, business decisions and exception ledger match the saved reference. No live action was taken.</p>',
 '<h2>Handoff and recovery</h2>'+line('Focus record',r.focus)+line('Handoff',label(r.handoff))+line('Review',label(r.review.state))+line('Site checks',r.siteChecks.length)+line('Interrupted',r.review.interrupted?'Yes':'No')+line('Backup restored',r.review.restored?'Yes':'No'));
 $('panel').innerHTML=body;
}
function choose(n){
 result=null;index=n;document.querySelector('nav a').href='index.html?case='+n;
 history.replaceState(null,'','?case='+n);const t=cases[n];$('pick').selectedIndex=n;
 $('domain').textContent=label(t.domain)+'  /  Operations';$('title').textContent=stories[t.scenario][0];
 $('counter').textContent='Case '+String(n+1).padStart(3,'0')+' / '+cases.length;
 $('msg').textContent='Ready to simulate';document.querySelector('details').hidden=true;
 document.querySelector('pre').textContent='';view(0);lock(false);
}
function lock(b){$('pick').disabled=$('run').disabled=b;$('prev').disabled=b||!index;$('next').disabled=b||index===cases.length-1}
async function get(url,method='GET'){const res=await fetch(url,{method,cache:'no-store'});if(!res.ok)throw Error();return res.json()}
$('run').onclick=async()=>{
 choose(index);lock(true);$('msg').textContent='Running the shift and checking receipts…';
 try{
  const r=await get('/run/'+index,'POST');
  if(r.id!==cases[index].id||r.diagnostic!=='PASS'||r.status!=='BLOCKED')throw Error();
  result=r;view(1);document.querySelector('pre').textContent=JSON.stringify({...r,ontology:undefined},null,2);
  document.querySelector('details').hidden=false;$('msg').textContent='Reference matched · '+r.id;
 }catch{result=null;view(0);$('msg').textContent='Result unavailable or unmatched. Check the local server and retry.'}
 finally{lock(false)}
};
tabs.forEach((b,i)=>b.onclick=()=>view(i));
$('pick').onchange=()=>choose($('pick').selectedIndex);
$('prev').onclick=()=>choose(index-1);$('next').onclick=()=>choose(index+1);
get('/cases').then(data=>{
 if(data.length!==240)throw Error();cases=data;
 for(const t of data)$('pick').add(new Option(label(t.domain)+' · '+fmt(t.records)+' records · '+stories[t.scenario][0]+' · Seed '+t.seed,t.id));
 const requested=Number(new URLSearchParams(location.search).get('case'));
 choose(Number.isInteger(requested)&&cases[requested]?requested:0);
}).catch(()=>{$('title').textContent='Library unavailable';$('msg').textContent='Start node rehearsal/preview.cjs and open http://127.0.0.1:4174/';lock(true)});
