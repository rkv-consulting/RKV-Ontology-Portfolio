'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {ShiftCapacity}=require('../lab/shift-capacity.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
globalThis.fetch=()=>{throw Error('Offline synthetic test')};
if (!isMainThread && workerData?.race) {
  const {file,config,claim,gate}=workerData;
  const shift=new ShiftCapacity(file,config),signal=new Int32Array(gate);
  parentPort.postMessage('ready');
  Atomics.wait(signal,0,0,5000);
  try { parentPort.postMessage(shift.claim(claim)) } finally {shift.close()}
} else {
  const test=require('node:test');
  const {assessSiteVisits}=require('../adapters/site-visits.cjs');
  const f=require('../examples/visits/case.json');
  const cfg={tenant:'demo',start:0,end:480,
    sites:['A','B'].map((siteId,i)=>({siteId,owner:['Kim','Lee'][i],resources:['T'],skill:'repair'})),
    workers:[{id:'T',origin:'A',skills:['repair']}],travel:{A:{B:15},B:{A:20}}};
  const a={tenant:'demo',siteId:'A',owner:'Kim',visitId:'V1',worker:'T',start:30,end:60};
  const b={...a,siteId:'B',owner:'Lee'};
  const fixture=t=>{const dir=fs.mkdtempSync(path.join(__dirname,'field-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'shift.sqlite')};
  function temporary(config,fn){ const m=new ShiftCapacity(':memory:',config);try{fn(m)}finally{m.close()} }
  test('Nine published appointments, exact four/five-hour boundary, same IDs at foreign site isolated',()=>{
    assert.equal(f.input.visits.length,9);
    const sites=cfg.sites.map(s=>({...s,tenant:'demo',region:'East',timeZone:'America/New_York',capacity:25,resources:['TECH1','TECH2','T']}));
    const visits=f.input.visits.map(v=>({...v,siteId:'A'}));
    const other={...visits[0],siteId:'B',amountCents:777777};
    const run=hours=>assessSiteVisits({...f.input,...f.assessment,resource:'TECH1',incident:'crew-001',hours,visits:[...visits,other],sites,siteId:'A',region:'East'}).assessment.forecast;
    const four=run(4),five=run(5);
    assert.deepEqual(four.cases.flatMap(c=>c.orderIds).sort(),['V1','V2','V3']);
    assert.deepEqual([four.lateOrders,four.exposedCents,four.cases.filter(c=>c.eligible).map(c=>c.customer)],[3,270000,['C1']]);
    assert.deepEqual(five.cases.flatMap(c=>c.orderIds).sort(),['V1','V2','V3','V4']);
    assert.deepEqual([five.lateOrders,five.exposedCents,five.cases.filter(c=>c.eligible).map(c=>c.customer)],[4,370000,['C1','C4']]);
    temporary(cfg,m=>{assert.deepEqual(m.list(a),[]);assert.equal(m.claim({...a,visitId:four.cases.find(c=>c.eligible).orderIds[0]}).decision,'RESERVED');assert.equal(m.list(a).length,1)});
  });
  test('No membership, owner, matching qualification or directed travel evidence means no reservation',()=>{
    for (const [config,claim,reason] of [
      [{...cfg,travel:{}},b,'NO_TRAVEL_EVIDENCE'],[{...cfg,travel:{A:{B:null}}},b,'NO_TRAVEL_EVIDENCE'],
      [{...cfg,workers:[{id:'T',origin:'A'}]},a,'NO_QUALIFICATION'],
      [{...cfg,workers:[{id:'T',origin:'A',skills:['other']}]},a,'NO_QUALIFICATION'],
      [cfg,{...a,owner:'Lee'},'SITE_OR_OWNER'],[cfg,{...a,tenant:'other'},'SITE_OR_OWNER'],
      [cfg,{...a,worker:'X'},'NO_MEMBERSHIP'],[cfg,{...a,end:500},'INVALID_WINDOW_OR_ID']
    ]) temporary(config,m=>{assert.deepEqual(m.claim(claim),{decision:'HOLD',reason});assert.deepEqual(m.list(a),[]);assert.deepEqual(m.list(b),[])});
  });
  test('Elapsed time must fit on both sides of an inserted visit; exact threshold suffices',()=>temporary(cfg,m=>{
    assert.equal(m.claim(a).decision,'RESERVED');
    assert.equal(m.claim({...a,start:120,end:160,visitId:'V2'}).decision,'RESERVED');
    assert.equal(m.claim({...b,start:74,end:100}).reason,'TRAVEL_CONFLICT');
    assert.equal(m.claim({...b,start:75,end:101}).reason,'TRAVEL_CONFLICT');
    assert.equal(m.claim({...b,start:75,end:100}).decision,'RESERVED');
    assert.equal(m.list(a).length,2);assert.equal(m.list(b).length,1);
  }));
  test('Handoff persists and invalidates an already-open dispatcher',t=>{
    const file=fixture(t),x=new ShiftCapacity(file,cfg),y=new ShiftCapacity(file,cfg);
    try{
      assert.equal(x.claim(a).decision,'RESERVED');x.transfer('A','Kim','Sam');
      assert.equal(y.claim(a).reason,'STALE_ROSTER');assert.throws(()=>y.list(a));assert.throws(()=>x.list(a));
    }finally{x.close();y.close()}
    assert.throws(()=>new ShiftCapacity(file,cfg),/Roster differs/);
    const fresh=structuredClone(cfg);fresh.sites[0].owner='Sam';fresh.revision=1;
    const z=new ShiftCapacity(file,fresh);
    try{assert.deepEqual(z.list({...a,owner:'Sam',revision:1}).map(v=>[v.assignedBy,v.owner]),[['Kim','Sam']]);assert.equal(z.claim({...b,revision:1}).reason,'OVERLAP')}finally{z.close()}
  });
  test('Returning to an earlier owner cannot revive an outdated assignment',t=>{
    const file=fixture(t),x=new ShiftCapacity(file,cfg),y=new ShiftCapacity(file,cfg);
    try{
      assert.equal(x.transfer('A','Kim','Sam'),1);assert.equal(x.transfer('A','Sam','Kim'),2);
      assert.equal(y.claim(a).reason,'STALE_ROSTER');
      assert.equal(x.claim(a).reason,'SITE_OR_OWNER');
      assert.equal(x.claim({...a,revision:2}).decision,'RESERVED');
    }finally{x.close();y.close()}
  });
  test('Two workers racing at two sites claim one substitute exactly once, durable after restart',async t=>{
    const file=fixture(t);new ShiftCapacity(file,cfg).close();
    const gate=new SharedArrayBuffer(4),signal=new Int32Array(gate);let ready=0;
    const results=await Promise.all([a,b].map(claim=>new Promise((resolve,reject)=>{
      const worker=new Worker(__filename,{workerData:{race:true,gate,claim,file,config:cfg}});
      let result;
      worker.on('message',msg=>{
        if(msg==='ready'){if(++ready===2){Atomics.store(signal,0,1);Atomics.notify(signal,0)}}else result=msg;
      });
      worker.on('error',reject);
      worker.on('exit',code=>{if(code||!result)reject(Error('race worker failed'));else resolve(result)});
    })));
    assert.deepEqual(results.map(x=>x.decision).sort(),['HOLD','RESERVED']);
    const winner=results[0].decision==='RESERVED'?a:b;
    const z=new ShiftCapacity(file,cfg);
    try{
      assert.equal(z.list(a).length+z.list(b).length,1);assert.equal(z.claim(winner).replayed,true);
      assert.equal(z.claim({...winner,end:70}).reason,'CHANGED_INTENT');
      assert.equal(z.list(a).length+z.list(b).length,1);
    }finally{z.close()}
  });
}
