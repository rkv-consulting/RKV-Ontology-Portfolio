'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {ChangeIndex}=require('../lab/changes.cjs');
const tenant='demo', MAX=Number.MAX_SAFE_INTEGER;
const page=(o,orders,s,support)=>({tenant,complete:true,orders:{revision:o,changes:orders},
  support:{revision:s,changes:support}});
// Independent oracle: regroup the public rows() output in JavaScript.
const oracle=rows=>{
  const m=new Map();
  for(const {customer,decision,cents} of rows) {
    const k=customer+'\0'+decision, g=m.get(k)||{customer,decision,count:0,cents:0};
    g.count++;g.cents+=cents;m.set(k,g);
  }
  return [...m.values()].sort((a,b)=>a.customer<b.customer?-1:a.customer>b.customer?1:
    a.decision<b.decision?-1:a.decision>b.decision?1:0);
};
const legacy=raw=>raw.exec(`DROP TRIGGER exposure_add;DROP TRIGGER exposure_drop;
  DROP TRIGGER exposure_edit;DROP TABLE exposure;`);
const setup=t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-exposure-'));
  const file=path.join(dir,'delta.sqlite'), open=[];
  t.after(()=>{for(const x of open) try{x.close();}catch{} fs.rmSync(dir,{recursive:true,force:true});});
  return {file,open:()=>{const x=new ChangeIndex(file);open.push(x);return x;},
    raw:()=>{const x=new DatabaseSync(file);open.push(x);return x;}};
};
const orders=Array.from({length:40},(_,i)=>({tenant,id:'K'+i,customer:'C'+(i%8),cents:1000+i}));
const accounts=Array.from({length:9},(_,i)=>({tenant,id:'C'+i,ticket:i===3}));

test('exposure follows reassignment, deletion, ticket change, replay and rollback',t=>{
  const s=setup(t); let x=s.open();
  assert.deepEqual(x.exposure(),[]);
  assert.equal(x.apply(page(1,orders,1,accounts)),40);
  assert.deepEqual(x.exposure(),oracle(x.rows()));
  assert.equal(x.exposure().length,8);           // C8 has no orders: no empty group
  assert.deepEqual(x.exposure().find(g=>g.customer==='C3'),
    {customer:'C3',decision:'HOLD',count:5,cents:1003+1011+1019+1027+1035});
  // Reassign K1 C1->C2, delete K9 (C1), ticket C0 on, delete every C7 order.
  const c7=orders.filter(o=>o.customer==='C7').map(o=>({tenant,id:o.id,remove:true}));
  const step=page(2,[{...orders[1],customer:'C2',cents:7},{tenant,id:'K9',remove:true},...c7],
    2,[{...accounts[0],ticket:true}]);
  const before=x.exposure(), rows=x.rows();
  // Rollback: deferred foreign key failure at COMMIT, incomplete page, bad row.
  assert.throws(()=>x.apply(page(2,step.orders.changes,2,[{tenant,id:'C4',remove:true}])),/FOREIGN KEY/);
  assert.throws(()=>x.apply({...step,complete:false}),/Incomplete/);
  assert.throws(()=>x.apply(page(2,[...step.orders.changes,{tenant,id:'KX',customer:'C1',cents:-1}],2,[])),
    /Invalid commitment/);
  assert.deepEqual(x.exposure(),before);
  assert.deepEqual(x.rows(),rows);
  assert.equal(x.apply(step),5+1+1+5);           // C0 orders, K1, K9, C7 orders
  const after=x.exposure();
  assert.deepEqual(after,oracle(x.rows()));
  assert.equal(after.some(g=>g.customer==='C7'),false);
  assert.deepEqual(after.filter(g=>g.customer==='C0').map(g=>g.decision),['HOLD']);
  assert.deepEqual(after.find(g=>g.customer==='C1'),{customer:'C1',decision:'REVIEW',count:3,
    cents:1017+1025+1033});
  assert.deepEqual(after.find(g=>g.customer==='C2'),{customer:'C2',decision:'REVIEW',count:6,
    cents:1002+1010+1018+1026+1034+7});
  // Restart and replay: same page is a no-op, exposure is persisted.
  x.close(); x=s.open();
  assert.equal(x.apply(step),0);
  assert.deepEqual(x.exposure(),after);
  // Only affected groups move: tamper with C5 out of band, touch only C6.
  const raw=s.raw();
  raw.exec("UPDATE exposure SET cents=cents+1 WHERE customer='C5'");
  assert.equal(x.apply(page(3,[{...orders[6],cents:1}],3,[])),1);
  const c5=x.exposure().find(g=>g.customer==='C5'), c6=x.exposure().find(g=>g.customer==='C6');
  assert.equal(c5.cents,1005+1013+1021+1029+1037+1);   // untouched group kept the tamper
  assert.equal(c6.cents,1+1014+1022+1030+1038);
  raw.exec("UPDATE exposure SET cents=cents-1 WHERE customer='C5'");
  assert.deepEqual(x.exposure(),oracle(x.rows()));
  assert.throws(()=>raw.exec("UPDATE decisions SET cents=0"),/replaced, not updated/);
});

test('unsafe cent sums are refused atomically',t=>{
  const s=setup(t); const x=s.open();
  const big=[{tenant,id:'A1',customer:'C0',cents:MAX-5},{tenant,id:'A2',customer:'C1',cents:9}];
  assert.equal(x.apply(page(1,big,1,accounts.slice(0,2))),2);
  const before={e:x.exposure(),r:x.rows()};
  // Moving A2 under C0 would make C0 exceed MAX_SAFE_INTEGER.
  assert.throws(()=>x.apply(page(2,[{...big[1],customer:'C0'}],1,[])),/unsafe_exposure/);
  assert.deepEqual(x.exposure(),before.e);
  assert.deepEqual(x.rows(),before.r);
  // Checkpoint did not advance: the same revision still applies when safe.
  assert.equal(x.apply(page(2,[{...big[1],customer:'C0',cents:5}],1,[])),1);
  assert.deepEqual(x.exposure(),[{customer:'C0',decision:'REVIEW',count:2,cents:MAX}]);
  assert.deepEqual(x.exposure(),oracle(x.rows()));
});

test('existing database without exposure is upgraded, unsafe legacy refused',t=>{
  const s=setup(t); let x=s.open();
  x.apply(page(1,orders,1,accounts));
  const expected=oracle(x.rows());
  x.close();
  const raw=s.raw();
  legacy(raw);                                     // pre-patch shape: no table, no triggers
  assert.equal(raw.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'exposure%'").get().n,0);
  x=s.open();
  assert.deepEqual(x.exposure(),expected);
  assert.equal(x.apply(page(2,[{tenant,id:'K0',remove:true}],1,[])),1);
  assert.deepEqual(x.exposure(),oracle(x.rows()));
  x.close();
  legacy(raw);
  raw.exec(`INSERT INTO decisions VALUES('Z1','C1',${MAX},'REVIEW')`);
  assert.throws(()=>new ChangeIndex(s.file),/unsafe_exposure/);
  assert.equal(raw.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'exposure%'").get().n,0);
});

test('opening a database with a missing maintenance trigger repairs stale totals',t=>{
  const s=setup(t);
  let index=s.open();
  index.apply(page(1,orders,1,accounts));
  index.close();
  const raw=s.raw();
  raw.exec("DROP TRIGGER exposure_drop; DELETE FROM decisions WHERE id='K0'; DELETE FROM promises WHERE id='K0';");
  index=s.open();
  assert.deepEqual(index.exposure(),oracle(index.rows()));
  index.apply(page(2,[orders[0]],1,[]));
  assert.deepEqual(index.exposure(),oracle(index.rows()));
});
