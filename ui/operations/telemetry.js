'use strict';
function renderTelemetry(rows,totals){
 const bins=totals.map(()=>Array(28).fill(0));
 const actions=new Map();
 rows.forEach((r,i)=>{
  const j=Math.floor(i*28/rows.length);
  bins[0][j]++;if(r.state)bins[1][j]++;
  if(r.state==='HELD')bins[2][j]++;
  if(r.state==='REAPPROVAL')bins[3][j]++;
  actions.set(r.action,(actions.get(r.action)||0)+1);
 });
 el('metrics').innerHTML=['Records','Exceptions','Held','Stale'].map((name,k)=>{
  const max=Math.max(1,...bins[k]);
  const bars=bins[k].map((n,j)=>{
   const h=28*n/max;
   return '<rect x="'+4*j+'" y="'+(30-h)+'" width="2.5" height="'+Math.max(h,1)+'" fill="'+(n?'#ccc':'#666')+'"><title>Group '+(j+1)+' · '+fmt(n)+'</title></rect>';
  }).join('');
  return '<div class="metric"><small>'+name+'</small><b>'+fmt(totals[k])+'</b><svg viewBox="0 0 112 32" aria-label="'+name+' by ordered record group">'+bars+'</svg></div>';
 }).join('');
 const panel=document.createElement('div');panel.className='distribution';
 panel.innerHTML='<small>Decision mix · Site selection</small>'+Array.from(actions).sort((a,b)=>b[1]-a[1]).map(([name,n])=>'<div>'+esc(label(name))+'<span>'+fmt(n)+'</span></div><div class="meter"><i style="width:'+n*100/rows.length+'%"></i></div>').join('');
 el('conversation').append(panel);
}
function delayCurve(rows,code,hours,affected){
 const limit=Math.max(48,Math.ceil(hours/24)*24),bins=Array(limit+1).fill(0);
 for(const row of rows){
  const r=row.commitment;
  if(r.resource!==code||r.state!=='open'||r.due<r.planned)continue;
  const late=r.due-r.planned+1;
  if(late<=limit)bins[late]++;
 }
 for(let i=1;i<=limit;i++)bins[i]+=bins[i-1];
 if(bins[hours]!==affected)throw Error('Delay analysis mismatch');
 const x=i=>65+700*i/limit,y=n=>119-99*n/Math.max(1,bins[limit]);
 const path=bins.map((n,i)=>i?'H'+x(i)+'V'+y(n):'M65 119').join('');
 let guides='';
 for(let i=0;i<=4;i++){
  const t=i*limit/4,n=Math.round(bins[limit]*i/4);
  guides+='<path d="M65 '+y(n)+'H765 M'+x(t)+' 20V119" stroke="#353535" stroke-dasharray="3 4"/><text x="'+x(t)+'" y="140" text-anchor="middle">'+t+'h</text>';
  if(i===0||i===4&&n>0)guides+='<text x="55" y="'+(y(n)+4)+'" text-anchor="end">'+fmt(n)+'</text>';
 }
 return '<div class="curve"><div>Newly late by delay <span>'+fmt(affected)+' at '+hours+'h</span></div><svg role="img" aria-label="Cumulative late commitments by delay" viewBox="0 0 790 148"><defs><linearGradient id="wash" x2="0" y2="1"><stop stop-color="white" stop-opacity=".32"/><stop offset="1" stop-color="white" stop-opacity=".02"/></linearGradient></defs>'+guides+'<path d="'+path+'V119H65Z" fill="url(#wash)"/><path d="'+path+'" stroke="white" stroke-width="2" fill="none"/><path d="M'+x(hours)+' 10V119" stroke="white" stroke-dasharray="4 3"/><circle cx="'+x(hours)+'" cy="'+y(affected)+'" r="5" fill="white" stroke="black" stroke-width="2"/></svg></div>';
}
