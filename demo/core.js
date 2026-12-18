'use strict';
// All source amounts are integer USD cents. One commitment represents one distinct billable item.
const Impact = (() => {
 const profiles = {
  commerce:{title:'E-commerce',unit:'orders',node:'West distribution hub',incident:'Outbound pickup missed',source:'Order system + warehouse',move:'Review alternate fulfillment',owner:'Dispatch lead',proof:'Check carrier acceptance and net cancellations',min:40,max:1250,horizon:60,cost:12},
  service:{title:'Field service',unit:'jobs',node:'North technician team',incident:'Crew unavailable',source:'Job schedule + CRM',move:'Find a qualified backup crew',owner:'Service manager',proof:'Confirm completed visits and paid invoices',min:130,max:1900,horizon:48,cost:30},
  software:{title:'B2B software',unit:'activations',node:'EU setup queue',incident:'Provisioning outage',source:'Contracts + provisioning log',move:'Review recovery of contracted access',owner:'Support lead',proof:'Check successful activation and retained fees',min:80,max:2200,horizon:36,cost:25},
  manufacturing:{title:'Manufacturing',unit:'lots',node:'Line 4 inspection bench',incident:'Equipment downtime',source:'Production orders + inspection plan',move:'Review qualified alternate capacity',owner:'Production planner',proof:'Check signed inspection and actual deliveries',min:500,max:6000,horizon:96,cost:80},
  advisory:{title:'Professional services',unit:'milestones',node:'Engagement review desk',incident:'Review backlog',source:'Project tracker + fee schedule',move:'Route to a qualified second reviewer',owner:'Engagement lead',proof:'Confirm accepted deliverables and fees collected',min:250,max:5000,horizon:72,cost:60}
 };
 const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
 const integer=(x,lo,hi)=>Number.isSafeInteger(x)&&x>=lo&&x<=hi;
 const validId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(x);
 function defaults(sector='commerce'){
   check(Object.hasOwn(profiles,sector),'Unknown sector');
   return {hours:24,risk:20,margin:40,recovery:50,cost:profiles[sector].cost,capacity:25}
 }
 function validate(p){
   for(const [x,hi] of Object.entries({hours:336,risk:100,margin:100,recovery:100,cost:100000,capacity:10000})){
    check(integer(p[x],0,hi),'Invalid input '+x)
   }
 }
 // Seeded synthetic data, streamed so the interface need not keep a million source rows.
 function* rows(sector,n,seed=42){
   check(Object.hasOwn(profiles,sector)&&integer(n,1,2000000)&&integer(seed,1,2147483646),'Invalid fixture size, sector or seed');
   const f=profiles[sector];let x=seed;
   const next=k=>{x=(x*16807)%2147483647;return Math.floor(x*k/2147483647)};
   const accounts=Math.max(5,Math.ceil(n/3));
   for(let i=1;i<=n;i++){
     const c=1+next(accounts);
     const customer='C'+String(c).padStart(6,'0');
     const resource='R'+(next(5)+1),planned=1+next(168),due=planned+next(f.horizon+7)-6;
     const amount=(f.min+next(f.max-f.min+1))*100;
     const state=['completed','cancelled','open','open','open','open','open','open','open','open'][next(10)];
     yield {tenant:'demo',id:'K'+String(i).padStart(7,'0'),customer,resource,planned,due,amount,state,ticket:c%11===0}
   }
 }
 function analyze(iterable,delay,tenant='demo',resource='R1',trustedGenerator=false){
   check(integer(delay,0,336)&&validId(tenant)&&validId(resource),'Invalid delay or scope');
   const seen=new Set(), prior=new Map(), groups=new Map();
   let total=0,unrelated=0,closed=0,prelate=0,safe=0,affected=0,exposure=0;
   for(const row of iterable){
     const {id,customer,planned,due,amount,state,ticket}=row;
     if(!trustedGenerator){
       check(tenant===row.tenant&&[id,customer,row.resource].every(validId),'Invalid IDs or wrong tenant');
       check(!seen.has(id),'Duplicate billable item ID');seen.add(id);
       check(integer(amount,0,1e10)&&integer(planned,-1e9,1e9)&&integer(due,-1e9,1e9),'Invalid USD cents or time');
       check(['open','cancelled','completed'].includes(state)&&typeof ticket==='boolean','Invalid state or ticket');
       check(!prior.has(customer)||prior.get(customer)===ticket,'Conflicting ticket status for a customer in this incident');prior.set(customer,ticket);
     }
     total++;
     if(row.resource!==resource){unrelated++;continue}
     if(state!=='open'){closed++;continue}
     if(planned>due){prelate++;continue}
     if(planned+delay<=due){safe++;continue}
     affected++;exposure+=amount;check(Number.isSafeInteger(exposure),'Exposure outside safe integer range');
     if(!groups.has(customer))groups.set(customer,{customer,exposure:0,count:0,ticket,items:[]});
     const g=groups.get(customer);g.exposure+=amount;g.count++;
     g.items.push({id,amount,planned,due,late:planned+delay-due})
   }
   const impacted=[...groups.values()].sort((a,b)=>b.exposure-a.exposure||(a.customer<b.customer?-1:a.customer>b.customer?1:0));
   return {tenant,resource,delay,total,unrelated,closed,prelate,safe,affected,exposure,impacted}
 }
 function fixture(sector,n,seed,delay){
   const r=analyze(rows(sector,n,seed),delay,'demo','R1',true);
   r.sector=sector;r.incident=sector+'-'+seed+'-'+n;r.synthetic=true;
   return r;
 }
 function plan(data,p){
   validate(p);check(p.hours===data.delay,'Recompute affected customers after changing delay');
   const gross=a=>a*(p.risk/100)*(p.recovery/100)*(p.margin/100);
   const selected=[];let existing=0,eligible=0,value=0;
   for(const g of data.impacted){
    if(g.ticket){existing++;continue}
    if(gross(g.exposure)<=p.cost*100+1e-7)continue;
    eligible++;
    if(selected.length<p.capacity){selected.push(g);value+=g.exposure}
   }
   const atRisk=data.exposure*(p.risk/100),saved=value*(p.risk/100)*(p.recovery/100);
   const contribution=gross(value),cost=selected.length*p.cost*100;
   return {atRisk,selected,selectedExposure:value,existing,eligible,cost,contribution,saved,net:contribution-cost,remaining:atRisk-saved}
 }
 function taskBatch(data,decision){
   check(data.synthetic===true&&data.tenant==='demo','Only generated cases can produce simulated tasks');
   return {tenant:'demo',incident:data.incident,tasks:decision.selected.map(({customer,exposure,count})=>
     ({customer,exposure,count,owner:profiles[data.sector].owner}))}
 }
 function publicTotals(rows){
   const ids=new Set();let total=0,affected=0;
   for(const r of rows){
    check(!ids.has(r.entity)&&r.period==='2026-06'&&integer(r.total,1,1e9)&&integer(r.affected,0,r.total),'Invalid or repeated public record');
    ids.add(r.entity);total+=r.total;affected+=r.affected
   }
   check(rows.length===12&&total===607577&&affected===10019,'DOT totals do not reconcile');
   return {total,affected,rate:affected/total,byCount:[...rows].sort((a,b)=>b.affected-a.affected),byRate:[...rows].sort((a,b)=>b.affected/b.total-a.affected/a.total)}
 }
 return {profiles,defaults,rows,analyze,fixture,plan,taskBatch,publicTotals};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Impact;
