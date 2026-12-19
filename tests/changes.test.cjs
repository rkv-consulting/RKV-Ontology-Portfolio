'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ChangeIndex}=require('../lab/changes.cjs');
const tenant='demo';
const page=(o,orders,s,support)=>({tenant,complete:true,orders:{revision:o,changes:orders},
  support:{revision:s,changes:support}});
for(const n of [250,10000,100000]) test('paired delta matches independent rebuild at '+n,t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-changes-'));
  const file=path.join(dir,'delta.sqlite');
  let index=new ChangeIndex(file);
  t.after(()=>{index.close();fs.rmSync(dir,{recursive:true,force:true});});
  const orders=Array.from({length:n},(_,i)=>({tenant,id:'K'+i,customer:'C'+(i%50),cents:i+100}));
  const accounts=Array.from({length:50},(_,i)=>({tenant,id:'C'+i,ticket:false}));
  assert.equal(index.apply(page(1,orders,1,accounts)),n);
  const update=page(2,[{tenant,id:'K1',remove:true},{...orders[2],customer:'C0',cents:3}],
    2,[{...accounts[0],ticket:true}]);
  assert.throws(()=>index.apply({...update,complete:false}),/Incomplete/);
  assert.throws(()=>index.apply(page(2,update.orders.changes,2,[{tenant,id:'C4',remove:true}])),/FOREIGN KEY/);
  assert.equal(index.apply(update),n/50+2);
  index.close();
  index=new ChangeIndex(file);
  assert.equal(index.apply(update),0);
  assert.throws(()=>index.apply(page(2,[],2,[])),/Conflicting/);
  assert.throws(()=>index.apply(page(4,[],2,[])),/Gap/);
  const expected=orders.filter(r=>r.id!=='K1').map(({id,customer,cents})=>{
    if(id==='K2'){customer='C0';cents=3;}
    return {id,customer,cents,decision:customer==='C0'?'HOLD':'REVIEW'};
  }).sort((a,b)=>a.id<b.id?-1:1);
  assert.deepEqual(index.rows(),expected);
});

test('two connections and a restart cannot relaunch an uncertain worker',t=>{
  const {RunLedger}=require('../lab/run-ledger.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-runs-'));
  const file=path.join(dir,'runs.sqlite');
  const a=new RunLedger(file), b=new RunLedger(file);
  t.after(()=>{b.close();fs.rmSync(dir,{recursive:true,force:true});});
  assert.equal(a.claim('r1','A',10,5),true);
  assert.equal(b.claim('r1','B',10,5),false);
  a.close();
  assert.equal(b.state('r1',15),'UNKNOWN');
  assert.equal(b.claim('r1','B',16,5),false);
  const proof={id:'r1',worker:'A',receipt:'ok1',tenant:'demo'};
  assert.throws(()=>b.confirm('r1','A',()=>({...proof,tenant:'other'})),/evidence/);
  assert.equal(b.confirm('r1','A',()=>proof),true);
  assert.equal(b.state('r1',20),'DONE');
});
