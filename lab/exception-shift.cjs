'use strict';
// Offline shift ledger. A separate file represents a synthetic internal review desk.
// An acknowledgment is a review receipt only. It never implies a business resolution.
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const path=require('node:path');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function prepare(dir,t,rows){
 const records=[],unique=new Set();
 for(const [id,decision,reason,amount,access] of rows){
  if(['CLEAR','BOOKED','CLOSED','ROUTINE','RESERVED'].includes(decision))continue;
  const site=id.match(/^S(\d+)R\d+$/);
  assert(site && Number(site[1])<t.sites);
  assert(!unique.has(id),'Duplicate work item');unique.add(id);
  let role;
  switch(t.domain){
   case 'commerce':role=decision==='ACTION'?'fulfillment':'account-review';break;
   case 'field-service':role='dispatcher';break;
   case 'property':assert.equal(access,'NOT_INFERRED');role='duty';break;
   case 'manufacturing':role=decision==='REVIEW'?'quality':'materials';break;
   default:throw Error('Unexpected domain')
  }
  const current=role+'-S'+site[1];
  const owner=t.scenario==='owner-change'?current+'-next':current;
  const blocked=decision==='REVIEW'||reason==='EARLIER_SHORTAGE'||reason==='CHECK_DEADLINE';
  const state=blocked?'HELD':owner!==current?'REAPPROVAL':'QUEUED';
  records.push([id,owner,state,amount,decision,reason,current]);
 }
 const ledger=new DatabaseSync(path.join(dir,'dispatch.sqlite'));
 try{
  ledger.exec('CREATE TABLE work(batch INTEGER PRIMARY KEY,body TEXT NOT NULL,stamp TEXT NOT NULL); BEGIN');
  const add=ledger.prepare('INSERT INTO work VALUES(?,?,?)');
  for(let i=0;i<records.length;i+=500){
   const body=records.slice(i,i+500);
   const stamp=hash([t.id,body,'synthetic-supervisor']);
   add.run(i/500,JSON.stringify(body),stamp)
  }
  ledger.exec('COMMIT')
 }finally{ledger.close()}
 return records.length;
}
function processShift(dir,t,send,onReadback){
 const ledger=new DatabaseSync(path.join(dir,'dispatch.sqlite'),{readOnly:true});
 const desk=new DatabaseSync(path.join(dir,'receiver.sqlite'));
 try{
  desk.exec('CREATE TABLE IF NOT EXISTS receipts(batch INTEGER PRIMARY KEY,stamp TEXT UNIQUE NOT NULL,body TEXT NOT NULL)');
  const insert=desk.prepare('INSERT INTO receipts VALUES(?,?,?)'),find=desk.prepare('SELECT * FROM receipts WHERE batch=?');
  const output=[];let receipts=0,holds=0,stale=0,batches=0;
  if(send)desk.exec('BEGIN IMMEDIATE');
  for(const page of ledger.prepare('SELECT * FROM work ORDER BY batch').iterate()){
   const records=JSON.parse(page.body);
   assert.equal(page.stamp,hash([t.id,records,'synthetic-supervisor']));
   const ready=records.filter(r=>r[2]==='QUEUED');
   if(ready.length){
    assert(ready.every(r=>r[1]===r[6]),'Stale review');
    if(send)insert.run(page.batch,page.stamp,JSON.stringify(ready));
    const ticket=find.get(page.batch);
    assert.equal(ticket?.stamp,page.stamp);
    const reviewed=JSON.parse(ticket.body);
    assert.equal(reviewed.length,ready.length);
    let j=0;
    for(const r of records)if(r[2]==='QUEUED'){
     const seen=reviewed[j++];
     assert.equal(JSON.stringify(seen),JSON.stringify(r),'Changed receipt');
     r[2]='REVIEWED';receipts++
    }
    batches++;
   }else assert.equal(find.get(page.batch),undefined);
   for(const r of records){
    if(r[2]==='HELD')holds++;else if(r[2]==='REAPPROVAL')stale++;
    output.push(r.slice(0,4))
   }
  }
  assert.equal(desk.prepare('SELECT count(*) n FROM receipts').get().n,batches);
  if(send)desk.exec('COMMIT');
  if(!send && onReadback)onReadback(output);
  return {observed:hash(output),exceptions:output.length,receipts,holds,stale,batches};
 }finally{desk.close();ledger.close()}
}
module.exports={prepare,processShift};
