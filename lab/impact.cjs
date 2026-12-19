'use strict';
// Incremental customer impact for one delay forecast. Each accepted revision touches only the
// orders it names and the customers those orders belong to before and after the change.
// snapshot() equals demo/core.js analyze() over the current rows (same criteria and group order).
const crypto=require('node:crypto');
const ROW_KEYS=['tenant','id','customer','resource','planned','due','amount','state','ticket'];
const STATES=new Set(['open','cancelled','completed']);
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(x);
const integer=(x,lo,hi)=>Number.isSafeInteger(x)&&x>=lo&&x<=hi;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const sameKeys=(o,keys)=>Reflect.ownKeys(o).length===keys.length&&keys.every(k=>{
  const field=Object.getOwnPropertyDescriptor(o,k);
  return field?.enumerable&&Object.hasOwn(field,'value');
});
const fail=msg=>{throw new Error(msg)};
const check=(ok,msg)=>{if(!ok)fail(msg)};

function normalize(c){
  check(plain(c),'Malformed change');
  if(Object.hasOwn(c,'remove')){
    check(sameKeys(c,['tenant','id','remove'])&&c.remove===true,'Malformed removal');
    check(c.tenant==='demo','Foreign tenant');
    check(validId(c.id),'Invalid order ID');
    return {tenant:'demo',id:c.id,remove:true};
  }
  check(sameKeys(c,ROW_KEYS),'Malformed order row');
  check(c.tenant==='demo','Foreign tenant');
  check([c.id,c.customer,c.resource].every(validId),'Invalid IDs');
  check(integer(c.amount,0,1e10)&&integer(c.planned,-1e9,1e9)&&integer(c.due,-1e9,1e9),'Invalid USD cents or time');
  check(STATES.has(c.state)&&typeof c.ticket==='boolean','Invalid state or ticket');
  const r={};for(const k of ROW_KEYS)r[k]=c[k];return Object.freeze(r);
}

class ImpactIndex{
  constructor(delay,resource='R1'){
    check(integer(delay,0,336)&&validId(resource),'Invalid delay or scope');
    this.delay=delay;this.resource=resource;this.revision=0;
    this.rows=new Map();          // id -> frozen row
    this.tickets=new Map();       // customer -> {t,f} row counts over all rows (analyze conflict rule)
    this.groups=new Map();        // customer -> {exposure, ids:Set, ticket}
    this.lateOrders=0;this.exposedCents=0;
    this.digests=[];              // revision-1 -> sha256 of canonical request
  }
  late(r){return r.resource===this.resource&&r.state==='open'&&r.planned<=r.due&&r.planned+this.delay>r.due}
  #count(r,d,touched){
    const t=this.tickets.get(r.customer)||{t:0,f:0};
    if(r.ticket)t.t+=d;else t.f+=d;
    if(t.t||t.f)this.tickets.set(r.customer,t);else this.tickets.delete(r.customer);
    touched.add(r.customer);
    if(!this.late(r))return;
    let g=this.groups.get(r.customer);
    if(!g){g={exposure:0,ids:new Set(),ticket:r.ticket};this.groups.set(r.customer,g)}
    g.exposure+=d*r.amount;this.exposedCents+=d*r.amount;this.lateOrders+=d;
    if(d>0){g.ids.add(r.id);g.ticket=r.ticket}else g.ids.delete(r.id);
    if(!g.ids.size)this.groups.delete(r.customer);
  }
  apply(batch){
    check(plain(batch)&&sameKeys(batch,['tenant','revision','complete','changes']),'Malformed batch');
    check(batch.tenant==='demo','Foreign tenant');
    check(batch.complete===true,'Incomplete batch');
    check(Number.isSafeInteger(batch.revision)&&batch.revision>=1,'Invalid revision');
    check(Array.isArray(batch.changes)&&batch.changes.length>0,'Malformed changes');
    const changes=[];
    for(let i=0;i<batch.changes.length;i++){
      const item=Object.getOwnPropertyDescriptor(batch.changes,i);
      check(item&&Object.hasOwn(item,'value'),'Malformed changes');
      changes.push(normalize(item.value));
    }
    const ids=new Set();
    for(const c of changes){check(!ids.has(c.id),'Duplicate order ID in batch');ids.add(c.id)}
    const digest=crypto.createHash('sha256').update(JSON.stringify([batch.revision,changes])).digest('hex');
    if(batch.revision<=this.revision){
      check(this.digests[batch.revision-1]===digest,'Revision '+batch.revision+' already applied with different content');
      return {revision:batch.revision,replayed:true,changes:0,customers:0};
    }
    check(batch.revision===this.revision+1,'Expected revision '+(this.revision+1));
    for(const c of changes)if(c.remove)check(this.rows.has(c.id),'Unknown order '+c.id);
    // Apply with an undo log so any rejected batch leaves the index unchanged.
    const undo=[],touched=new Set(),before={late:this.lateOrders,cents:this.exposedCents};
    const snapGroup=new Map();
    const save=customer=>{if(!snapGroup.has(customer)){const g=this.groups.get(customer);
      snapGroup.set(customer,g?{exposure:g.exposure,ids:new Set(g.ids),ticket:g.ticket}:null);
      const t=this.tickets.get(customer);snapGroup.set('\u0000'+customer,t?{...t}:null)}};
    try{
      for(const c of changes){
        const old=this.rows.get(c.id);undo.push([c.id,old]);
        if(old){save(old.customer);this.#count(old,-1,touched)}
        if(c.remove)this.rows.delete(c.id);
      }
      // Remove all old contributions first. A net-safe batch must never
      // temporarily exceed the exact integer range during a transfer.
      for(const c of changes){
        if(c.remove)continue;
        save(c.customer);this.rows.set(c.id,c);this.#count(c,1,touched);
      }
      for(const customer of touched){const t=this.tickets.get(customer);
        check(!t||!(t.t&&t.f),'Conflicting ticket status for customer '+customer)}
      check(Number.isSafeInteger(this.exposedCents),'Exposure outside safe integer range');
    }catch(e){
      for(let i=undo.length-1;i>=0;i--){const [id,old]=undo[i];if(old)this.rows.set(id,old);else this.rows.delete(id)}
      for(const [k,v] of snapGroup){
        if(k.startsWith('\u0000')){const c=k.slice(1);if(v)this.tickets.set(c,v);else this.tickets.delete(c)}
        else if(v)this.groups.set(k,v);else this.groups.delete(k);
      }
      this.lateOrders=before.late;this.exposedCents=before.cents;
      throw e;
    }
    this.revision=batch.revision;this.digests.push(digest);
    return {revision:this.revision,replayed:false,changes:changes.length,customers:touched.size};
  }
  snapshot(){
    const groups=[...this.groups].map(([customer,g])=>({customer,exposureCents:g.exposure,
      orderIds:[...g.ids].sort((a,b)=>a<b?-1:a>b?1:0),ticket:g.ticket}))
      .sort((a,b)=>b.exposureCents-a.exposureCents||(a.customer<b.customer?-1:a.customer>b.customer?1:0));
    return {lateOrders:this.lateOrders,exposedCents:this.exposedCents,groups};
  }
}
module.exports={ImpactIndex};
