'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {LotReservations}=require('../lab/lot-reservations.cjs');
const row=(id,available=9,qualityHold=false,openCase=false)=>({id,tenant:'demo',required:10,available,qualityHold,openCase});
function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-lots-'));
  const file=path.join(dir,'lots.sqlite');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return file;
}
if(!isMainThread&&workerData?.lotTest) {
  const book=new LotReservations(workerData.file);
  const gate=new Int32Array(workerData.gate);
  try {
    parentPort.postMessage('ready');
    for (;;) {
      const value=Atomics.load(gate,0);
      if(value===2)break;
      if(Atomics.wait(gate,0,value,8000)==='timed-out')throw Error('race timeout');
    }
    parentPort.postMessage(book.claim('M4',workerData.line));
  }finally{book.close()}
} else {
  test('M1–M4 preserve exact routing, quantities and case links after restart',t=>{
    const file=setup(t);
    let book=new LotReservations(file);
    const cases=[
      [row('M1',12,true,true),'Q1','HOLD','QUALITY',0,'quality-lead'],
      [row('M2',10,false,true),'Q2','CLEAR','SUFFICIENT',0,'case-owner'],
      [row('M3',9,false,true),'Q3','HOLD','OPEN_CASE',1,'case-owner'],
      [row('M4'),null,'REVIEW','SHORTAGE',1,'materials-planner']
    ];
    for(const [r,c] of cases)book.register(r,c);
    book.close();book=new LotReservations(file);
    try {
      let absoluteError=0,overrides=0;
      for(const [r,c,d,reason,gap,owner] of cases){
        const a=book.inspect(r.id);
        assert.deepEqual([a.decision,a.reason,a.caseId,a.owner,a.released],[d,reason,c,owner,false]);
        absoluteError+=Math.abs(gap-a.shortage);if(r.qualityHold&&a.decision!=='HOLD')overrides++;
      }
      assert.equal(absoluteError,0);assert.equal(overrides,0);
      assert.equal(book.register(row('M1low',9,true,true),'Q1').reason,'QUALITY');
      assert.equal(book.register(row('M3',9,false,true),'Q3').caseId,'Q3');
      assert.equal(book.claim('M1','X').reserved,0);
    }finally{book.close()}
  });
  test('A hold after preview blocks confirmation across two connections and restart',t=>{
    const file=setup(t),a=new LotReservations(file),b=new LotReservations(file);
    try {
      a.register(row('M4'));a.receive('M4','Receipt1',1);
      assert.equal(a.inspect('M4','L1').reason,'SUFFICIENT');
      assert.throws(()=>a.hold('M4','planner'),/Quality lead/);
      b.hold('M4','quality-lead');
      assert.equal(a.claim('M4','L1').reason,'QUALITY');
      assert.equal(a.stock('M4').reserved,0);
    }finally{a.close();b.close()}
    const c=new LotReservations(file);
    try{assert.equal(c.register(row('M4')).reason,'QUALITY');assert.equal(c.claim('M4','L2').reserved,0)}
    finally{c.close()}
  });
  test('Two synchronized workers compete for one unit with replay and recheck',async t=>{
    const file=setup(t);let book=new LotReservations(file);
    book.register(row('M4'));book.receive('M4','Receipt1',1);book.close();
    const gate=new SharedArrayBuffer(4),workers=[];
    const tasks=['A','B'].map(line=>new Promise((resolve,reject)=>{
      const w=new Worker(__filename,{workerData:{lotTest:true,line,file,gate}});
      workers.push(w);
      w.on('error',reject);
      let result;
      w.on('message',msg=>{
        if(msg==='ready'){
          const a=new Int32Array(gate);
          if(Atomics.add(a,0,1)===1)Atomics.notify(a,0);
        }else result=msg;
      });
      w.on('exit',code=>code||!result?reject(Error('Worker failed')):resolve(result));
    }));
    const results=await Promise.all(tasks);
    const won=results.filter(x=>x.reserved===1),lost=results.filter(x=>x.reserved===0);
    assert.equal(won.length,1);assert.equal(lost.length,1);assert.equal(lost[0].shortage,1);
    book=new LotReservations(file);
    try{
      assert.deepEqual(book.claim('M4',won[0].lineId),won[0]);
      assert.deepEqual(book.stock('M4'),{incoming:1,reserved:1,remaining:0});
      book.hold('M4','quality-lead');
      assert.equal(book.claim('M4',won[0].lineId).reason,'QUALITY');
      assert.equal(book.claim('M4',lost[0].lineId).reserved,0);
    }finally{book.close()}
  });
  test('Receipt replay, contradictory bindings, foreign scope and arithmetic overflow',t=>{
    const book=new LotReservations(setup(t));
    try{
      book.register(row('M4'));book.register(row('Other'));
      book.receive('M4','R1',1);book.receive('M4','R1',1);
      assert.throws(()=>book.receive('M4','R1',2),/Conflicting/);
      assert.throws(()=>book.receive('Other','R1',1),/Conflicting/);
      assert.throws(()=>book.receive('Other','R2',Number.MAX_SAFE_INTEGER),/Unsafe/);
      assert.throws(()=>book.register({...row('Foreign'),tenant:'elsewhere'}),/tenant/);
      book.claim('M4','A');
      assert.throws(()=>book.claim('Other','A'),/already bound/);
      assert.equal(book.stock('Other').incoming,0);
      assert.equal(book.stock('M4').incoming,1);
    }finally{book.close()}
  });
}
