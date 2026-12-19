'use strict';
let duration=180, breakdown='site';
function meter(values,color,caption) {
 const peak=Math.max(...values,1), width=56/values.length;
 return `<svg class="mini" viewBox="0 0 56 31" role="img" aria-label="${esc(caption)}">${values.map((v,i)=>{
 const height=27*v/peak;
 return `<rect x="${i*width+1.5}" y="2" width="${width-3}" height="27" rx="1" fill="${color}" opacity=".12"/><rect x="${i*width+1.5}" y="${29-height}" width="${width-3}" height="${height}" rx="1" fill="${color}" opacity="${v===peak?1:.62}"/>`
 }).join('')}</svg>`
}
function metric(){
 const a=site<0?sites:[sites[site]], rows=scoped(), v=a.reduce((x,s)=>x+s.volume,0), avg=a.reduce((x,s)=>x+s.sla*s.volume,0)/v;
 const chart=(fn,tint)=>a.length===1?'':meter(a.length<=9?a.map(fn):Array.from({length:8},(_,i)=>a.slice(Math.floor(i*a.length/8),Math.floor((i+1)*a.length/8)).reduce((n,s)=>n+fn(s),0)),tint,a.length<=9?a.map(s=>s.name+' '+fn(s)).join(', '):'Totals by eight groups of locations');
 const dial=`<svg class="mini" viewBox="0 0 56 34" aria-hidden="true"><g stroke-width="4" fill="none" transform="rotate(-90 39 17)"><circle cx="39" cy="17" r="14" stroke="#353535"/><circle cx="39" cy="17" r="14" pathLength="100" stroke="#b9b9b9" stroke-dasharray="${avg} 100"/></g></svg>`;
 const severity=`<svg class="mini" viewBox="0 0 56 31" role="img" aria-label="${pri.map((p,i)=>rows.filter(r=>r.p===i).length+' '+p).join(', ')}">${pri.map((p,i)=>{
 const n=rows.filter(r=>r.p===i).length*5/Math.max(...pri.map((p,k)=>rows.filter(r=>r.p===k).length));
 return `<rect x="${i*14+2}" y="${29-n*5}" width="10" height="${n*5}" fill="${colors[i]}" rx="1"/>`
 }).join('')}</svg>`;
 const items=[[model?model.volume:site<0?'Active orders':({'Commerce':'Active orders','Property':'Work orders','Field service':'Service jobs','Manufacturing':'Production orders'})[a[0].domain],v.toLocaleString('en-US'),a.length===1?a[0].name:a.length+' locations','go:chart',chart(s=>s.volume,'#b1b1b1')],
 ['On-time rate',avg.toFixed(1)+'%','Target 98%','go:chart',dial],
 ['Open exceptions',rows.length,rows.filter(r=>!r.p).length+' critical','go:queue',severity],
 ['Value at risk',money(sum(rows)),money(subtotal(rows))+' critical','exposure',chart(s=>sum(rows.filter(r=>s.id===r.site)),'#c1c1c1')]];
 return '<div class="metrics">'+items.map(([title,value,note,action,art],i)=>`<button class="metric" data-do="${action}"><div class="top">${title}</div><span class="number">${value}</span><small class="${i===2&&rows.some(r=>r.p===0)?'warn':''}">${note}</small>${art}</button>`).join('')+'</div>'
}
const timeLabel=m=>m===0?'Now':m<60?m+'m':m/60+'h';
const bucket=m=>scoped().filter(r=>r.due<=m);
const subtotal=rs=>sum(rs.filter(r=>r.p===0));
function deadlinePlot(){
 const rows=bucket(duration),total=sum(rows),peak=Math.max(4000,Math.ceil(total/4000)*4000);
 const unit=n=>money(n/1000)+'k', x=m=>m/duration*100,y=n=>100-n/peak*100;
 const step=critical=>{
 let amount=0,d='M0 100';
 for(const r of rows){
   if(critical&&r.p!==0)continue;
   amount+=r.value;d+=' H'+x(r.due)+' V'+y(amount)
 }
 return d+' H100'
 };
 const line=(d,c,id)=>`<defs><linearGradient id="${id}" x1="0%" y1="0%" x2="0%" y2="100%"><stop stop-color="${c}" stop-opacity=".29"/><stop offset="1" stop-color="${c}" stop-opacity=".015"/></linearGradient></defs><path d="${d} V100 H0Z" fill="url(#${id})"/><path d="${d}" vector-effect="non-scaling-stroke" stroke="${c}" stroke-width="2" ${id==='dueCritical'?'stroke-dasharray="5 4"':''} stroke-linejoin="round"  fill="none"/>`;
 const ticks=duration===60?4:6;
 const groups=rows.length>15?graphGroup(rows,r=>Math.ceil(12*r.due/duration)):rows.map(r=>[r.due,[r]]);
 const dots=groups.map(([_,items])=>{
  const r=items.at(-1),i=rows.indexOf(r);
  const n=sum(rows.slice(0,i+1));
  return `<button class="dataPoint" style="left:${x(r.due)}%;top:${y(n)}%" data-do="${items.length===1?'record:'+r.id:'results:'+items.map(it=>it.id).join(',')}" aria-label="${items.length===1?r.id:items.length+' cases'}, due in ${r.due} minutes, ${money(n)} cumulative"><span class="pointTip ${x(r.due)>60?'tipLeft':''} ${y(n)>60?'tipAbove':''}">${items.length===1?r.id:items.length+' cases'} · ${r.due}m<br>${money(sum(items))} added<br>${money(n)} total</span></button>`
 }).join('');
 return `<section class="panel timeline"><div class="panehead"><h2>Exposure by deadline</h2><div class="grow"></div><div class="segment" aria-label="Time horizon">${[60,180,360].map(t=>`<button data-do="period:${t}" class="${t===duration?'on':''}" aria-pressed="${t===duration}">${timeLabel(t)}</button>`).join('')}</div></div>
 <div class="plotShell">
 <button class="total" data-do="buckets" ${rows.length?'':'disabled'}><strong>${money(total)}</strong><small>${rows.length} due within ${timeLabel(duration)}</small></button>
 <div class="plotView" role="group" aria-label="Cumulative value of exceptions due within ${timeLabel(duration)}">
 ${Array.from({length:5},(_,i)=>`<div class="yTick" style="bottom:${25*i}%"><span>${i?unit(peak*i/4):'$0'}</span></div>`).join('')}
 ${Array.from({length:ticks+1},(_,i)=>`<div class="xTick" style="left:${100*i/ticks}%"><span>${timeLabel(duration*i/ticks)}</span></div>`).join('')}
 <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">${line(step(false),'#f7f7f7','dueArea')}${subtotal(rows)?line(step(true),'#bbbbbb','dueCritical'):''}</svg>
 ${dots}</div>
 <div class="series"><span>All priorities</span><span>Critical only</span></div></div></section>`
}
function breakdownPanel(){
 const counts=pri.map((p,i)=>scoped().filter(r=>r.p===i));
 const total=scoped().length;
 let a=0;
 const donut=counts.map((rs,i)=>{
  const start=a; a+=100*rs.length/total;
  return rs.length?`<circle cx="60" cy="60" r="50" pathLength="100" stroke="${colors[i]}" stroke-dasharray="${a-start-1} 100" stroke-dashoffset="${-start}" fill="none" stroke-width="13"/>`:''
 }).join('');
 const agg=new Map();
 for(const r of scoped()){
   const key=breakdown==='owner'?r.owner:sites[r.site].name;
   if(!agg.has(key))agg.set(key,[]);
   agg.get(key).push(r)
 }
 const groups=[...agg].sort((a,b)=>sum(b[1])-sum(a[1]));
 const peak=Math.max(...groups.map(g=>sum(g[1])),1);
 return `<section class="panel distribution"><div class="panehead"><h2>Open exceptions</h2></div><div class="distributionBody">
 <div class="donut"><svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${donut}</g></svg><strong>${total}</strong></div>
 <div>${counts.map((rs,i)=>`<button class="keyRow" ${rs.length?'':'disabled'} data-do="priority:${i}"><em style="color:${colors[i]}"></em>${pri[i]}<b>${rs.length}</b></button>`).join('')}</div></div></section>
 <section class="panel ranking"><div class="panehead"><h2>Exposure</h2><div class="grow"></div><div class="segment">${['site','owner'].map(k=>btn('By '+k,'break:'+k,'',breakdown===k?'on':'')).join('')}</div></div>
 <div class="padded">${groups.map(([key,rs])=>`<button class="rankLine" data-do="results:${rs.map(r=>r.id).join(',')}"><span>${esc(key)}</span><span class="rankTrack">${pri.map((_,i)=>`<span style="background:${colors[i]};width:${100*sum(rs.filter(r=>r.p===i))/peak}%"></span>`).join('')}</span><b>${money(sum(rs))}</b></button>`).join('')}<small>Values reflect open exceptions, not realized losses or savings.</small></div></section>`
}
