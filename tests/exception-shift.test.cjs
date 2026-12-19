'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {prepare,processShift}=require('../lab/exception-shift.cjs');
const expected=require('../expected-shift.cjs');
const hash=r=>require('node:crypto').createHash('sha256').update(JSON.stringify(r)).digest('hex');
function folder(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-queue-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
const trial={domain:'property',id:'property/10000/routine/17',sites:5,scenario:'routine'};
const list=Array.from({length:1001},(_,i)=>['S'+(i%5)+'R'+i,'URGENT',i%3?'REPORTED_URGENT':'CHECK_DEADLINE',0,'NOT_INFERRED']);
test('all pages reconcile exactly, with held items retained across restart',t=>{
 const dir=folder(t);assert.equal(prepare(dir,trial,list),1001);
 const result=processShift(dir,trial,true);assert.equal(result.receipts,667);assert.equal(result.holds,334);
 assert.equal(result.observed,hash(expected(trial,list)));assert.deepEqual(processShift(dir,trial,false),result);
 assert.throws(()=>processShift(dir,trial,true),/UNIQUE/);
 assert.deepEqual(processShift(dir,trial,false),result)
});
test('changed owner never produces an old-owner receipt',t=>{
 const dir=folder(t),trial2={...trial,scenario:'owner-change',id:'property/10000/owner-change/17'};
 prepare(dir,trial2,list);const result=processShift(dir,trial2,true);
 assert.equal(result.receipts,0);assert.equal(result.stale,667);assert.equal(result.observed,hash(expected(trial2,list)));
});
test('a missing receipt stops verification',t=>{
 const dir=folder(t);prepare(dir,trial,list);processShift(dir,trial,true);
 const desk=new DatabaseSync(path.join(dir,'receiver.sqlite'));desk.exec('DELETE FROM receipts WHERE batch=1');desk.close();
 assert.throws(()=>processShift(dir,trial,false),/Expected values/);
});
test('changed payload with unchanged count cannot get outcome credit',t=>{
 const dir=folder(t);prepare(dir,trial,list);processShift(dir,trial,true);
 const desk=new DatabaseSync(path.join(dir,'receiver.sqlite'));desk.exec("UPDATE receipts SET body=json_set(body,'$[0][1]','unassigned') WHERE batch=0");desk.close();
 assert.throws(()=>processShift(dir,trial,false),/Changed receipt/);
});
