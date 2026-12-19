'use strict';
// Reproduce the per-customer read strategy with the current mocks and
// queue. Keep this isolated from the fast path to measure actual counts.
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {controlFor,EARLY}=require('./controls.cjs');
const {preview}=require('../integrations/http/preview.cjs');
const {ReviewQueue}=require('./queue.cjs');
const {createRoster}=require('./agents.cjs');
const {startDesk}=require('./desk-client.cjs');

async function baseline(count=10000) {
  assert([250,10000].includes(count));
  const dir=mkdtempSync(join(tmpdir(),'rkv-baseline-'));
  let requests=0,reads=0,posts=0,queue,desk;
  const fixture={capturedAt:EARLY,seed:42,dataset:'synthetic',count};
  const token=randomBytes(24).toString('hex'), clock=()=>Date.parse(EARLY);
  const settings={...fixture,token,log:()=>requests++};
  const orders=require('../mock-feeds/orders/server.cjs').create(settings);
  const support=require('../mock-feeds/support/server.cjs').create(settings);
  const file=join(dir,'desk.sqlite');
  try {
    const opts={orders:(await orders.listen(0)).url,support:(await support.listen(0)).url,
      token,clock,control:controlFor(fixture),limit:100,maxBytes:2*1024*1024};
    const read=()=>{reads++;return preview(opts);};
    desk=await startDesk(file,{dropAfterCommit:true});
    const adapter={
      async create(key,payload) {
        posts++;
        try { return await desk.create(key,payload); }
        catch(error) {
          if(posts===1 && await desk.close()===73) desk=await startDesk(file);
          throw error;
        }
      },
      lookup:key=>desk.lookup(key)
    };
    queue=new ReviewQueue(join(dir,'queue.sqlite'),{desk:adapter,read,clock,allow:createRoster().allow});
    const start=performance.now();
    const {forecast}=await read();
    const keys=[];
    for(const c of forecast.cases.filter(c=>c.eligible)) {
      const {key,proposal}=await queue.propose('planner',c.customer);
      queue.review('manager',key,proposal.token,true);
      await queue.dispatch('dispatcher',key);
      keys.push(key);
    }
    const elapsedMs=Math.round(performance.now()-start);
    assert.equal(posts,keys.length);
    for(const key of keys) assert.equal(await queue.reconcileAsync('verifier',key),'VERIFIED');
    return {orders:count,requests,reads,posts,elapsedMs,lateOrders:forecast.lateOrders,
      exposedCents:forecast.exposedCents,keys};
  } finally {
    queue?.close();
    await Promise.all([orders.close(),support.close(),desk?.close()]);
    rmSync(dir,{recursive:true,force:true});
  }
}
if(require.main===module) baseline(Number(process.argv[2]||10000)).then(r=>console.log(JSON.stringify(r,null,2)));
module.exports={baseline};
