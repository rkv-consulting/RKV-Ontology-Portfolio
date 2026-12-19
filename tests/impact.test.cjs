'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Impact=require('../demo/core.js');
const {ImpactIndex}=require('../lab/impact.cjs');
const tenant='demo';
const lex=(a,b)=>a<b?-1:a>b?1:0;
// Independent oracle: full demo/core.js analyze over the current rows, reshaped to the snapshot contract.
const oracle=(rows,delay,resource='R1')=>{
  const r=Impact.analyze([...rows.values()],delay,tenant,resource);
  return {lateOrders:r.affected,exposedCents:r.exposure,groups:r.impacted.map(g=>
    ({customer:g.customer,exposureCents:g.exposure,orderIds:g.items.map(i=>i.id).sort(lex),ticket:g.ticket}))};
};
const seeded=seed=>{let x=seed;return k=>{x=(x*16807)%2147483647;return Math.floor(x*k/2147483647)}};
const batch=(revision,changes)=>({tenant,revision,complete:true,changes});
const lateRow=(id,customer,amount,ticket=false)=>({tenant,id,customer,resource:'R1',planned:10,due:12,amount,state:'open',ticket});

for(const [sector,n,delay] of [['commerce',3000,24],['service',2000,6],['manufacturing',1500,48]])
test(`incremental snapshot equals full analyze: ${sector} n=${n} delay=${delay}`,()=>{
  const model=new Map(),idx=new ImpactIndex(delay);
  const all=[...Impact.rows(sector,n,7)];
  for(const r of all)model.set(r.id,r);
  assert.equal(idx.apply(batch(1,all)).changes,n);
  assert.deepEqual(idx.snapshot(),oracle(model,delay));
  const next=seeded(99);let nextId=n+1;const kinds=[0,0,0,0,0];
  for(let rev=2;rev<=60;rev++){
    const ids=[...model.keys()],used=new Set(),changes=[];
    for(let k=0;k<1+next(8);k++){
      const id=ids[next(ids.length)];if(used.has(id))continue;used.add(id);
      const old=model.get(id),kind=next(5);
      let c;
      if(kind===0)c={tenant,id,remove:true};
      else if(kind===1){ // transfer to another customer, keeping that customer's ticket state
        const to=all[next(all.length)].customer;
        const tk=[...model.values()].find(r=>r.customer===to);
        c={...old,customer:to,ticket:tk?tk.ticket:old.ticket};
      }
      else if(kind===2)c={...old,amount:next(500000),due:old.planned+next(delay*2+1)-1};
      else if(kind===3)c={...old,state:['open','cancelled','completed'][next(3)],resource:'R'+(1+next(5))};
      else {const nid='N'+(nextId++);used.add(nid);c=lateRow(nid,old.customer,next(90000),old.ticket)}
      kinds[kind]++;changes.push(c);
    }
    idx.apply(batch(rev,changes));
    for(const c of changes)c.remove?model.delete(c.id):model.set(c.id,c);
    assert.deepEqual(idx.snapshot(),oracle(model,delay),'revision '+rev);
  }
  assert.ok(kinds.every(k=>k>=10),'each change kind exercised: '+kinds);
  assert.ok(idx.snapshot().lateOrders>0&&idx.snapshot().groups.length>1);
  // exact replay of an earlier revision is a no-op
  const before=JSON.stringify(idx.snapshot());
  assert.equal(idx.apply(batch(1,all)).replayed,true);
  assert.equal(JSON.stringify(idx.snapshot()),before);
});

test('corrections, transfers and deletion touch only named customers',()=>{
  const idx=new ImpactIndex(5);
  idx.apply(batch(1,[lateRow('A2','C1',300),lateRow('A10','C1',200),lateRow('B1','C2',400,true),
    {...lateRow('X1','C3',999),resource:'R2'}]));
  assert.deepEqual(idx.snapshot(),{lateOrders:3,exposedCents:900,groups:[
    {customer:'C1',exposureCents:500,orderIds:['A10','A2'],ticket:false},
    {customer:'C2',exposureCents:400,orderIds:['B1'],ticket:true}]});
  // correction: amount up
  assert.deepEqual(idx.apply(batch(2,[lateRow('B1','C2',700,true)])),{revision:2,replayed:false,changes:1,customers:1});
  assert.deepEqual(idx.snapshot().groups.map(g=>[g.customer,g.exposureCents]),[['C2',700],['C1',500]]);
  // correction: no longer late (due moved out of window) removes it
  idx.apply(batch(3,[{...lateRow('A2','C1',300),due:100}]));
  assert.deepEqual(idx.snapshot().groups.find(g=>g.customer==='C1').orderIds,['A10']);
  // transfer A10 from C1 to C4: C1 group disappears, C4 appears
  assert.equal(idx.apply(batch(4,[lateRow('A10','C4',200)])).customers,2);
  assert.deepEqual(idx.snapshot(),{lateOrders:2,exposedCents:900,groups:[
    {customer:'C2',exposureCents:700,orderIds:['B1'],ticket:true},
    {customer:'C4',exposureCents:200,orderIds:['A10'],ticket:false}]});
  // deletion
  idx.apply(batch(5,[{tenant,id:'B1',remove:true}]));
  assert.deepEqual(idx.snapshot(),{lateOrders:1,exposedCents:200,groups:[
    {customer:'C4',exposureCents:200,orderIds:['A10'],ticket:false}]});
  // ticket flip is allowed once every row of C2 is gone
  idx.apply(batch(6,[lateRow('B2','C2',50,false)]));
  assert.equal(idx.snapshot().groups.find(g=>g.customer==='C2').ticket,false);
});

test('replay, ordering and atomic rejection',()=>{
  const idx=new ImpactIndex(5);
  const r1=batch(1,[lateRow('A1','C1',100),lateRow('A2','C2',200)]);
  idx.apply(r1);
  const frozen=JSON.stringify(idx.snapshot());
  const same=()=>assert.equal(JSON.stringify(idx.snapshot()),frozen);
  assert.equal(idx.apply(structuredClone(r1)).replayed,true);same();
  assert.throws(()=>idx.apply(batch(1,[lateRow('A1','C1',101)])),/already applied/);
  assert.throws(()=>idx.apply(batch(3,[lateRow('A3','C1',1)])),/Expected revision 2/);
  assert.throws(()=>idx.apply(batch(0,[lateRow('A3','C1',1)])),/Invalid revision/);
  assert.throws(()=>idx.apply({...batch(2,[lateRow('A3','C1',1)]),complete:false}),/Incomplete/);
  assert.throws(()=>idx.apply({...batch(2,[lateRow('A3','C1',1)]),tenant:'other'}),/Foreign/);
  assert.throws(()=>idx.apply({...batch(2,[lateRow('A3','C1',1)]),extra:1}),/Malformed batch/);
  assert.throws(()=>idx.apply(batch(2,[])),/Malformed changes/);
  // each bad batch also carries a valid change that must not leak
  const good=lateRow('A1','C1',5000);
  const bad=[
    [{...lateRow('A3','C1',1),tenant:'other'},/Foreign/],
    [{tenant:'other',id:'A2',remove:true},/Foreign/],
    [{...lateRow('A3','C1',1),amount:-1},/cents/],
    [{...lateRow('A3','C1',1),amount:1.5},/cents/],
    [{...lateRow('A3','C1',1),state:'late'},/state/],
    [{...lateRow('A3','C1',1),ticket:'no'},/ticket/],
    [{...lateRow('A3','C1',1),id:'bad id'},/IDs/],
    [{...lateRow('A3','C1',1),note:'x'},/Malformed order/],
    [(()=>{const r=lateRow('A3','C1',1);delete r.due;return r})(),/Malformed order/],
    [{tenant,id:'A2',remove:false},/Malformed removal/],
    [{tenant,id:'ZZ',remove:true},/Unknown order/],
    [lateRow('A1','C1',7),/Duplicate/],
    [lateRow('A3','C1',1,true),/Conflicting ticket/],
    [lateRow('A2','C1',1,true),/Conflicting ticket/],
    [lateRow('A4','C9',Number.MAX_SAFE_INTEGER),/cents/],
  ];
  for(const [c,re] of bad){assert.throws(()=>idx.apply(batch(2,[good,c])),re,JSON.stringify(c));same();assert.equal(idx.revision,1)}
  // rejected batches did not consume revision 2
  idx.apply(batch(2,[good]));
  assert.equal(idx.snapshot().exposedCents,5200);
  // input objects mutated after apply do not change the index
  const row=lateRow('A5','C5',10);idx.apply(batch(3,[row]));row.amount=1e9;
  assert.equal(idx.snapshot().exposedCents,5210);
  assert.throws(()=>new ImpactIndex(337),/Invalid delay/);
  assert.throws(()=>new ImpactIndex(1,'bad scope'),/Invalid delay/);
});

test('one-row update work is bounded by touched customers, not source size',()=>{
  const idx=new ImpactIndex(24),all=[...Impact.rows('commerce',200000,3)];
  idx.apply(batch(1,all));
  const one={...all[0],amount:all[0].amount+100};
  const t0=process.hrtime.bigint();
  const r=idx.apply(batch(2,[one]));
  const ms=Number(process.hrtime.bigint()-t0)/1e6;
  assert.deepEqual([r.changes,r.customers],[1,1]);
  assert.ok(ms<50,'single-row apply took '+ms+'ms');
});

test('changing field accessors are rejected without reading them',()=>{
  const idx=new ImpactIndex(6);let reads=0;
  const row={...lateRow('A','C',50),get amount(){return ++reads===1?50:-1}};
  assert.throws(()=>idx.apply(batch(1,[row])),/Malformed/);
  assert.equal(reads,0);
  assert.equal(idx.revision,0);
});

test('batch and list accessors cannot change validated inputs',()=>{
  const idx=new ImpactIndex(6);let reads=0;
  const list=[lateRow('A','C',1)];
  assert.throws(()=>idx.apply({...batch(1,list),get revision(){reads++;return 1}}),/Malformed/);
  Object.defineProperty(list,0,{get(){reads++;return lateRow('A','C',1)}});
  assert.throws(()=>idx.apply(batch(1,list)),/Malformed/);
  assert.equal(reads,0);
  assert.equal(idx.revision,0);
});
