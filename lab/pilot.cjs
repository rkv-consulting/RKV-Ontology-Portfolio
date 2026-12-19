'use strict';
// Local-only exercise, using real HTTP requests to three sandbox services.
// No live AI, operator, service account or external customer data is involved.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createSync}=require('../integrations/http/sync.cjs');
const {SnapshotStore}=require('./store.cjs');
const {createRoster,modelInput,validateProposal}=require('./agents.cjs');
const {ReviewQueue}=require('./queue.cjs');
const {startDesk}=require('./desk-client.cjs');
const {SandboxDesk}=require('./destination.cjs');
const {EARLY}=require('./controls.cjs');
const {render}=require('./report.cjs');
const {rows}=require('../demo/core.js');

// Separate reference for relationship checks. In the 9-order case this
// belongs to the operator. Larger cases use another implementation of the
// same generator, not an independent source of real business truth.
function bindings(count) {
  if(count===9) return new Map(['C7','C8','C9','C1','C7','C7','C9','C9','C7']
    .map((c,i)=>['K'+(i+1),c]));
  return new Map(Array.from(rows('commerce',count,42),r=>[r.id,r.customer]));
}

async function pilot(dir,count=9) {
  if(![9,250,10000].includes(count)) throw Error('Choose 9, 250 or 10000 orders');
  fs.mkdirSync(dir,{mode:0o700});
  const roster=createRoster();
  const ownership=bindings(count);
  const db=basename=>path.join(dir,basename+'.sqlite');
  const clock=()=>Date.parse(EARLY);
  let requests=0, writes=0, lookups=0, crashes=0;
  const token=randomBytes(24).toString('hex');
  const settings={dataset:count===9?'incident':'synthetic',seed:42,count,capturedAt:EARLY,
    token,log:()=>requests++};
  const orders=require('../mock-feeds/orders/server.cjs').create(settings);
  const support=require('../mock-feeds/support/server.cjs').create(settings);
  let queue,desk,store;
  try {
    const left=await orders.listen(0), right=await support.listen(0);
    const connect=()=>createSync({orders:left.url,support:right.url,store,ownership,clock,token});
    const adapter={
      async create(key,payload) {
        writes++;
        try {return await desk.create(key,payload);}
        catch(error) {
          // The first desk process is configured to exit after committing.
          // Reopen the same database, never resubmit this request.
          if(writes===1) {
            const exit=await desk.close();
            if(exit!==73) throw Error('Expected the desk to exit after commit');
            desk=await startDesk(db('desk'));
            crashes++;
          }
          throw error;
        }
      },
      async lookup(key) {lookups++;return desk.lookup(key);}
    };
    const buildQueue=sync=>new ReviewQueue(db('workflow'),{desk:adapter,read:sync.read,clock,
      isCurrent:version=>store.current('demo')===version,allow:roster.allow});
    store=new SnapshotStore(db('sources'));
    desk=await startDesk(db('desk'),{dropAfterCommit:true});
    const sync=connect();
    queue=buildQueue(sync);
    const start=performance.now();
    const view=await sync.read();
    const coldMs=performance.now()-start, coldRequests=requests;
    assert(roster.allow('planner','propose','demo'));
    const {candidates,...scope}=modelInput(view);
    // Replace this deterministic stub with an approved inference service only
    // after evaluation. It may return a subset, but cannot author a write.
    const response=JSON.stringify({...scope,proposals:candidates});
    const selected=validateProposal(view,response);
    const proposals=await queue.proposeBatch('planner',selected,view.fingerprint);
    for(const p of proposals) queue.review('manager',p.key,p.proposal.token,true);
    const keys=proposals.map(p=>p.key);
    const states=await queue.dispatchBatch('dispatcher',keys);
    assert.equal(crashes,1);
    assert.equal(states[0],'UNKNOWN');
    assert.equal(states.filter(x=>x==='UNKNOWN').length,1);
    const batchRequests=requests;
    const pathMs=performance.now()-start;
    fs.writeFileSync(path.join(dir,'uncertain.json'),JSON.stringify(queue.snapshot(),null,2));
    queue.close(); queue=null;
    store.close(); store=null;
    store=new SnapshotStore(db('sources'));
    const restored=connect();
    queue=buildQueue(restored);
    for(const key of keys) assert.equal(await queue.reconcileAsync('verifier',key),'VERIFIED');
    await queue.dispatchBatch('dispatcher',keys); // automatic duplicate delivery
    assert.equal(writes,keys.length);
    const beforeRestartRead=performance.now();
    assert.equal((await restored.read()).fingerprint,view.fingerprint);
    const restartMs=performance.now()-beforeRestartRead;
    const warmTimes=[];
    const prewarmRequests=requests;
    for(let i=0;i<5;i++) {
      const t=performance.now();
      assert.equal((await restored.read()).fingerprint,view.fingerprint);
      warmTimes.push(performance.now()-t);
    }
    await desk.close(); desk=null;
    const audit=new SandboxDesk(db('desk'));
    let destinationCount;
    try { destinationCount=audit.count(); } finally { audit.close(); }
    assert.equal(destinationCount,keys.length);
    const snap=queue.snapshot();
    const receiptCount=new Set(snap.actions.map(a=>a.receipt)).size;
    assert.equal(receiptCount,keys.length);
    assert.equal(snap.outcomes.length,0);
    const metrics={orders:count,requests:batchRequests,imports:sync.metrics().imports,
      versionChecks:sync.metrics().versionChecks,hit:sync.metrics().hit,reloaded:restored.metrics().reloaded,
      approvalCount:keys.length,elapsedMs:Math.round(pathMs),crashRecovered:crashes===1,
      coldRequests,coldMs:Math.round(coldMs),ticketPosts:writes,ticketLookups:lookups,receiptCount,
      restartRequests:prewarmRequests-batchRequests,restartMs:Math.round(restartMs),
      additionalWarmRequests:requests-prewarmRequests,warmTimesMs:warmTimes.map(n=>+n.toFixed(2)),
      totalSourceRequests:requests,runTimeMs:Math.round(performance.now()-start)};
    const report={asOf:EARLY,metrics,roster:roster.list(),forecast:view.forecast,...snap,
      destinationCount,version:view.version,historical:null};
    fs.writeFileSync(path.join(dir,'verified-pair.json'),
      JSON.stringify(store.load('demo',view.version)),{mode:0o600,flag:'wx'});
    fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2));
    fs.writeFileSync(path.join(dir,'report.html'),render(report));
    return report;
  } finally {
    queue?.close();store?.close();
    await Promise.all([desk?.close(),orders.close(),support.close()]);
  }
}
if(require.main===module) {
  const [, ,dir,n='9']=process.argv;
  if(!dir) throw Error('Usage: node lab/pilot.cjs NEW_DIRECTORY [9|250|10000]');
  pilot(dir,Number(n)).then(r=>console.log(JSON.stringify(r.metrics,null,2))).catch(e=>{
    console.error(e);process.exitCode=1;
  });
}
module.exports={pilot,bindings};
