'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ChangeIndex}=require('../lab/changes.cjs');

test('paired pages preserve the reconstructed state through rejects and reopening',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-changes-sequence-'));
  const file=path.join(dir,'delta.sqlite');
  let index=new ChangeIndex(file);
  t.after(()=>{index.close();fs.rmSync(dir,{recursive:true,force:true});});
  const tenant='demo';
  const page=(o,orders,s,support)=>({tenant,complete:true,orders:{revision:o,changes:orders},
    support:{revision:s,changes:support}});
  const order=(id,customer,cents)=>({tenant,id,customer,cents});
  const account=(id,ticket)=>({tenant,id,ticket});
  const remove=id=>({tenant,id,remove:true});
  const expected=(id,customer,cents,decision)=>({id,customer,cents,decision});
  const initial=page(1,[order('K1','C1',101),order('K2','C2',202)],1,[account('C1',false),account('C2',true)]);
  const moved=page(2,[order('K1','C2',99),remove('K2')],1,[]);
  const flags=page(2,[],2,[remove('C1'),account('C2',false)]);
  const returnOrder=page(3,[order('K2','C1',303)],3,[account('C1',true)]);
  const states=[
    [initial,[expected('K1','C1',101,'REVIEW'),expected('K2','C2',202,'HOLD')]],
    [moved,[expected('K1','C2',99,'HOLD')]],
    [flags,[expected('K1','C2',99,'REVIEW')]],
    [returnOrder,[expected('K1','C2',99,'REVIEW'),expected('K2','C1',303,'HOLD')]]
  ];
  let prior=[];
  for(const [next,rows] of states){
    assert.throws(()=>index.apply({...next,complete:false}),/Incomplete/);
    assert.deepEqual(index.rows(),prior);
    index.apply(next);
    assert.deepEqual(index.rows(),rows);
    index.close();
    index=new ChangeIndex(file);
    assert.equal(index.apply(next),0);
    assert.deepEqual(index.rows(),rows);
    prior=rows;
  }
  for(const invalid of [
    page(4,[order('K1','C2',100),{...order('K2','C1',200),tenant:'demo-other'}],4,[account('C2',true)]),
    page(4,[order('K1','C2',100)],4,[remove('C1')]),
    moved
  ]){
    assert.throws(()=>index.apply(invalid));
    assert.deepEqual(index.rows(),prior);
  }
  index.apply(page(4,[remove('K2')],4,[remove('C1')]));
  assert.deepEqual(index.rows(),[expected('K1','C2',99,'REVIEW')]);
});

test('a second connection cannot replace accepted changes at the same revision',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-delta-two-'));
  const file=path.join(dir,'delta.sqlite');
  const a=new ChangeIndex(file), b=new ChangeIndex(file);
  t.after(()=>{a.close();b.close();fs.rmSync(dir,{recursive:true,force:true});});
  const tenant='demo';
  const page=(o,orders,s,support)=>({tenant,complete:true,orders:{revision:o,changes:orders},
    support:{revision:s,changes:support}});
  const order=cents=>({tenant,id:'K1',customer:'C1',cents});
  a.apply(page(1,[order(100)],1,[{tenant,id:'C1',ticket:false}]));
  const next=page(2,[order(110)],1,[]);
  assert.equal(a.apply(next),1);
  assert.equal(b.apply(next),0);
  assert.throws(()=>b.apply(page(2,[order(999)],2,[{tenant,id:'C1',ticket:true}])),/conflicting revision/i);
  const old=[{id:'K1',customer:'C1',cents:110,decision:'REVIEW'}];
  assert.deepEqual(a.rows(),old);
  assert.deepEqual(b.rows(),old);
  const support=page(2,[],2,[{tenant,id:'C1',ticket:true}]);
  assert.equal(b.apply(support),1);
  assert.deepEqual(a.rows(),[{...old[0],decision:'HOLD'}]);
  assert.equal(a.apply(support),0);
});
