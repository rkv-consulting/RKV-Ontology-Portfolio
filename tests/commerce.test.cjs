'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {assessOrders,checkReview}=require('../lab/order-ownership.cjs');
// Exact published demo exports at 0f32611. Authority is a separate hand-written ledger.
const csv=`tenant,id,customer,resource,planned,due,amount,state
demo,K1,C7,R1,10,10,12011,open
demo,K2,C8,R1,10,33,100000,open
demo,K3,C9,R1,10,11,46325,open
demo,K4,C1,R1,10,32,30000,open
demo,K5,C7,R1,10,13,20989,open
demo,K6,C7,R1,10,34,99001,open
demo,K7,C9,R1,10,9,99002,open
demo,K8,C9,R1,10,11,99003,cancelled
demo,K9,C7,R2,10,11,99004,open`;
const accountsCsv=`tenant,customer,ticket
demo,C8,true
demo,C1,false
demo,C9,false
demo,C7,false`;
function sample(){
 const orders=csv.split('\n').slice(1).map(row=>{
  const [tenant,id,customer,resource,planned,due,amount,state]=row.split(',');
  return {tenant,id,customer,resource,planned:+planned,due:+due,amount:+amount,state};
 });
 const accounts=accountsCsv.split('\n').slice(1).map(row=>{
  const [tenant,customer,ticket]=row.split(',');
  return {tenant,customer,ticket:ticket==='true'};
 });
 const manifest={
  "tenant": "demo",
  "commitments": ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9"],
  "accounts": ["C1", "C7", "C8", "C9"]
};
 const bindings=['C7','C8','C9','C1','C7','C7','C9','C9','C7'].map((customer,i)=>({
  tenant:'demo',id:'K'+(i+1),customer,from:0,to:2000,revision:'V1'
 }));
 return {orders,accounts,manifest,bindings,at:1000};
}
test('published R1 delay — all five amounts, exact reviews and holds',()=>{
 const f=sample(),a=assessOrders(f);
 assert.equal(a.status,'READY');assert.equal(a.affected,5);assert.equal(a.exposedCents,209325);
 assert.deepEqual(a.reviews,[{customer:'C7',orderIds:['K1','K5'],exposureCents:33000},{customer:'C9',orderIds:['K3'],exposureCents:46325}]);
 assert.deepEqual(a.holds,[{customer:'C8',orderIds:['K2'],exposureCents:100000,reason:'OPEN_TICKET'},{customer:'C1',orderIds:['K4'],exposureCents:30000,reason:'INSUFFICIENT_BENEFIT'}]);
 assert.deepEqual(checkReview(f,a,'C7'),a.reviews[0]);
 assert.throws(()=>checkReview(f,a,'C8'),/eligible/);
});
test('K3 falsely reassigned with rebuilt manifest is quarantined, no partial releases',()=>{
 const f=sample(),a=assessOrders(f);
 f.orders[2].customer='C7';f.manifest.commitments=f.orders.map(r=>r.id);
 const q=assessOrders(f);
 assert.equal(q.reason,'OWNER_MISMATCH');assert.deepEqual(q.reviews,[]);assert.equal(q.exposedCents,null);
 assert.throws(()=>checkReview(f,a,'C9'),/Stale/);
});
test('owner changes at inclusive start, no stale release, one new review',()=>{
 const f=sample();f.bindings.push({tenant:'demo',id:'K3',customer:'C7',revision:'V2',from:1500,to:2000});
 f.bindings[2].to=1500;f.at=1499;
 const a=assessOrders(f);assert.equal(a.validUntil,1500);
 f.at=1500;assert.equal(assessOrders(f).status,'QUARANTINED');
 f.orders[2].customer='C7';
 const b=assessOrders(f);assert.deepEqual(b.reviews,[{customer:'C7',orderIds:['K1','K3','K5'],exposureCents:79325}]);
 assert.throws(()=>checkReview(f,a,'C7'),/Stale/);
 assert.deepEqual(checkReview(f,b,'C7'),b.reviews[0]);
});
test('invalid evidence never yields a partial proposal',()=>{
 for(const change of [f=>f.orders.pop(),f=>f.accounts.pop(),f=>f.bindings.pop(),f=>f.bindings.push({...f.bindings[0]}),f=>f.at=2000,
  f=>f.orders[7].tenant='demo-other',f=>f.accounts[0].ticket=null,f=>f.orders[1].id='K3']){
  const f=sample();change(f);const result=assessOrders(f);
  assert.equal(result.status,'QUARANTINED');assert.deepEqual(result.reviews,[]);
 }
});
test('one cent above threshold clears, any new ticket or altered review invalidates prior evidence',()=>{
 const f=sample();f.orders[3].amount++;
 const a=assessOrders(f);assert.ok(a.reviews.some(r=>r.customer==='C1'));
 f.accounts[3].ticket=true;assert.throws(()=>checkReview(f,a,'C7'),/Stale/);
 f.accounts[3].ticket=false;a.reviews[0].orderIds.push('K3');assert.throws(()=>checkReview(f,a,'C7'),/Stale/);
});
