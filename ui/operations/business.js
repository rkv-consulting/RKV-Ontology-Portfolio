'use strict';
const profiles={
 property:{brand:'Haven Property',label:'Property',volume:'Work orders',place:'Building',count:1,source:'Facilities register',prefix:'WO',base:124,manager:'Maintenance',title:'Maintenance flow',rule:'Access check',blocked:'Entry and vendor dispatch stay on hold.',units:['Intake','Access log','Duty desk'],steps:['Report received','Check access','Request review'],baseSite:4},
 commerce:{brand:'Field Supply',label:'Commerce',volume:'Active orders',place:'Depot',count:3,source:'Order management',prefix:'ORD',base:420,manager:'Fulfillment',title:'Fulfillment flow',rule:'Allocation check',blocked:'No inventory is moved and no credit is issued.',units:['Orders','Allocation','Fulfillment'],steps:['Match order','Check stock','Request review'],baseSite:0},
 service:{brand:'Relay Service',label:'Field service',volume:'Scheduled jobs',place:'District',count:5,source:'Fleet schedule',prefix:'JOB',base:86,manager:'Dispatch',title:'Dispatch flow',rule:'Route check',blocked:'The route and calendar remain unchanged.',units:['Job intake','Crew roster','Dispatcher'],steps:['Read visit','Check overlap','Request review'],baseSite:3},
 manufacturing:{brand:'Axis Industrial',label:'Manufacturing',volume:'Production orders',place:'Plant',count:12,source:'Production ledger',prefix:'LOT',base:568,manager:'Quality',title:'Production flow',rule:'Quality check',blocked:'No lot is released and stock stays unchanged.',units:['Materials','Inspection','Quality desk'],steps:['Trace lot','Check inspection','Request review'],baseSite:1}
};
const selectedParams=new URLSearchParams(location.search);
const business=Object.hasOwn(profiles,selectedParams.get('business'))?selectedParams.get('business'):'';
const model=profiles[business];
const locationCount=model?Math.min(50,Math.max(1,Math.trunc(Number(selectedParams.get('size'))||model.count))):5;
const brand=model?model.brand:'Meridian Group';
const suffix=n=>String(n).padStart(2,'0');
const directory=['Ari Bell','Kai Lin','Nina Cole','Jay Blake','Eden Miles','Alex Grey','Reese Hill','Sam Patel','Emil Reed','Mila West','Tori Park','Joel Cruz'];
function makeBusiness(sites,records){
 if(!model)return;
 const originals=records.filter(r=>r.site===model.baseSite).map(r=>({...r,site:0}));
 const original=sites[model.baseSite];
 sites.length=0;records.length=0;
 for(let i=0;i<locationCount;i++){
   const place=model.place+' '+suffix(i+1),owner=i===0?originals[0].owner:directory[(i-1)%directory.length];
   const volume=model.base+((i*97)%(model.base*.6)|0);
   sites.push({name:place,id:i,kind:business+'-'+(i+1),domain:model.label,source:model.source,volume,sla:i?+(92.1+((i*37)%75)/10).toFixed(1):original.sla});
   if(!i){records.push(...originals);continue}
   const n=1+(i*7)%3;
   for(let j=0;j<n;j++){
    const seq=i*3+j,m=4+seq%14,slot=8+seq%9;
    const options={
      property:[['Leak reported in unit '+(100+seq),'The service log reports a leak in unit '+(100+seq)+'. Entry permission is missing.','Escalate to the duty lead and confirm access before assigning a visit.'],['Inspection needs access','The vendor requested entry at '+slot+':00. The access register has no approved slot.','Have the property coordinator confirm a window.'],['Filter service due','The service register lists '+m+' air filters for inspection.','Request completion evidence from maintenance.']],
      service:[['Crew booking conflict','The next job overlaps a confirmed appointment by '+m+' minutes.','Ask dispatch for a crew with an open slot.'],['Travel time exceeds window','The route exceeds its allowed window by '+m+' minutes.','Check coverage in the adjacent district.'],['Job closeout pending','The visit log for van '+seq+' lacks completion evidence.','Check the field report before closing the job.']],
      manufacturing:[['Lot awaiting inspection','The inspection record for '+m+' assemblies has no release decision.','Keep the lot on hold and request quality review.'],['Reserved material shortage',m+' units on line '+(j+1)+' already have reservations.','Check unallocated stock with materials planning.'],['Traceability gap','Lot scan '+(seq+700)+' lacks an inspection reference.','Ask quality control to reconcile the lot record.']],
      commerce:[['Allocation mismatch','The order is short by '+m+' units against confirmed inventory.','Ask fulfillment to check the available quantity.'],['Delivery zone conflict','The ship-to zone differs from the account record for route '+seq+'.','Request address verification before shipment.'],['Credit needs matching','Return '+(840+seq)+' appears on two invoice lines.','Reconcile both lines before issuing any credit.']]
    }[business];
    const k=(i+j)%3,[title,why,next]=options[k];
    const p=k===0?(i%3===0?0:1):k===1?2:3;
    records.push({site:i,id:model.prefix+'-'+(1000+seq),title,owner,why,next,p,due:30+p*51+(seq*13)%92,value:k===2?0:(business==='manufacturing'?880:115)*m})
   }
 }
 records.sort((a,b)=>a.due-b.due||a.p-b.p);
}
function businessMenu(){
 const options=Object.entries(profiles).map(([id,p])=>`<button class="preset" data-do="preset:${id}"><svg viewBox="-81 -79 162 126" aria-hidden="true">${window.processArt(id,false)}</svg><strong>${p.label}</strong><small>${p.count} ${p.place.toLowerCase()}${p.count===1?'':'s'}</small></button>`).join('');
 modal('Business examples',`<p>Choose a synthetic company to explore its work, sites and agent decisions.</p><div class="presets">${options}</div><div class="configure"><label for="industry">Industry</label><select id="industry">${Object.entries(profiles).map(([id,p])=>`<option value="${id}" ${business===id?'selected':''}>${p.label}</option>`).join('')}</select><label for="size">Locations (1–50)</label><input type="number" step="1" min="1" max="50" value="${model?locationCount:1}" id="size" required></div><div class="row">${btn('Open example','custom','','btn primary')}${btn('Meridian Group','preset:all','overview')}</div><p class="muted" style="margin-top:12px">Each company and size has its own local history.</p>`)
}
function visitBusiness(id,size){
 const u=new URL(location.href);u.search='';
 if(selectedParams.has('logo'))u.searchParams.set('logo',selectedParams.get('logo'));
 if(profiles[id]){u.searchParams.set('business',id);u.searchParams.set('size',size||profiles[id].count)}
 if(!motion)u.searchParams.set('motion','off');
 location.assign(u)
}
function graphGroup(rows,fn){
 const map=new Map();
 for(const r of rows){const key=fn(r);if(!map.has(key))map.set(key,[]);map.get(key).push(r)}
 return [...map]
}
function stageInfo(i){
 const rows=scoped(),urgent=rows.filter(r=>r.p<2),reviewed=rows.filter(r=>db.reviews[r.id]);
 const desc=[model.source+' lists '+rows.length+' exceptions across '+scope()+'.',urgent.length+' high or critical cases have '+money(sum(urgent))+' in combined exposure.',reviewed.length+' of '+rows.length+' items have local review tasks. '+model.blocked];
 const list=[rows,urgent,reviewed][i];
 modal(model.units[i],`<p>${esc(desc[i])}</p>${cards(list.slice(0,5))}<div class="row" style="margin-top:15px">${btn('Agent work','go:agents','agents','btn primary')}${btn('View queue','go:queue','queue')}</div>`)
}
function processMap(){
 const rs=scoped(),active=motion&&!reduceMotion.matches, narrow=innerWidth<660;
 const w=narrow?470:608,x=w/2;
 const sections=[rs.length+' open',rs.filter(r=>r.p<2).length+' urgent',rs.filter(r=>db.reviews[r.id]).length+(rs.filter(r=>db.reviews[r.id]).length===1?' task':' tasks')];
 const coords=[[narrow?88:106,86],[w-(narrow?88:106),86],[w-(narrow?90:114),252]];
 const calls=coords.map(([a,b],i)=>`<g transform="translate(${a},${b})" role="button" tabindex="0" data-do="station:${i}" aria-label="${model.units[i]} · ${sections[i]}">
 <rect class="base" x="-78" y="-31" width="156" height="62" rx="4" stroke="#666" fill="#151515"/>
 <text text-anchor="middle" font-size="17" y="-5" font-weight="560" fill="white">${model.units[i]}</text>
 <text text-anchor="middle" font-size="15" y="16" fill="#cfcfcf">${sections[i]}</text></g>`).join('');
 const leader=rs.find(r=>r.p===0)||rs[0];
 const mid=179;
 const paths=coords.map(([a,b],i)=>netPath(i?`M${x},${mid} L${a},${b}`:`M${a},${b} L${x},${mid}`,i)).join('')+netPath(`M${x},${mid} L${coords[0][0]},252`,4);
 const pick=`<g transform="translate(${coords[0][0]} 252)" role="button" tabindex="0" data-do="agent:${leader.id}" aria-label="Inspect ${leader.id} in Agent work"><rect x="-78" y="-31" width="156" height="62" rx="4" fill="white" stroke="white"/><text fill="#111" text-anchor="middle" y="-5" font-size="17" font-weight="640">${leader.id}</text><text fill="#242424" text-anchor="middle" y="16" font-size="15">${pri[leader.p]} · ${leader.due} min</text></g>`;
 const points=(site<0?sites:[sites[site]]).map((v,i,all)=>{
 const count=all.length,stride=Math.min(13,(w-120)/count),cx=x+(i-(count-1)/2)*stride;
 return `<rect x="${cx-2.5}" y="13" width="${Math.min(7,stride-2)}" height="${records.some(r=>r.site===v.id&&r.p<2)?15:7}" fill="${netColor(v)}"><title>${v.name} · ${records.filter(r=>r.site===v.id&&r.p<2).length} urgent</title></rect>`
 }).join('');
 const controls=(reduceMotion.matches?'':sym(motion?'Pause motion':'Play motion','motion',motion?'pause':'play'))+sym('Zoom out','minus','minus')+sym('Zoom in','plus','plus')+sym('Fit network','fit','expand');
 return `<div class="map processMap ${expanded?'expanded':''}"><div class="mapgrid"></div><div class="surface" style="transform:scale(${zoom})"><svg viewBox="0 0 ${w} 316" aria-label="${model.title} for ${scope()}">${points}<text x="${x}" y="44" text-anchor="middle" fill="#c5c5c5" font-size="13">${(site<0?sites:[sites[site]]).filter(v=>records.some(r=>r.site===v.id&&r.p<2)).length} of ${site<0?sites.length:1} with urgent work</text>${paths}${calls}${pick}<g transform="translate(${x} ${mid}) scale(${narrow?1.18:1.62})" aria-hidden="true">${window.processArt(business,active)}</g></svg></div><div class="legend">${btn(site<0?locationCount+' '+model.place.toLowerCase()+(locationCount===1?'':'s'):scope(),'scope','pin','textbtn')}</div><div class="zoom">${controls}</div></div>`
}
