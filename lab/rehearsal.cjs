'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {controlFor,REPLAY,EARLY}=require('./controls.cjs');
const {preview}=require('../integrations/http/preview.cjs');
const {SandboxDesk}=require('./destination.cjs');
const {ReviewQueue}=require('./queue.cjs');
const {render}=require('./report.cjs');

// These labels are test doubles for identities. No provider credentials exist.
const allow=(actor,role,tenant)=>tenant==='demo' && ({
  planner:'propose',manager:'approve',dispatcher:'dispatch',verifier:'verify'
})[actor]===role;

async function withSources(capturedAt,fn) {
  const fixture={capturedAt};
  const orders=require('../mock-feeds/orders/server.cjs').create(fixture);
  const support=require('../mock-feeds/support/server.cjs').create(fixture);
  try {
    const left=await orders.listen(0), right=await support.listen(0);
    const control=controlFor(fixture);
    return await fn(clock=>preview({orders:left.url,support:right.url,clock,control}));
  } finally { await Promise.all([orders.close(),support.close()]); }
}

async function rehearse(dir) {
  fs.mkdirSync(dir,{mode:0o700});
  const historical=await withSources(REPLAY,read=>read(()=>Date.parse(REPLAY)));
  if(historical.forecast.cases.some(c=>c.eligible)) throw Error('Historical work escaped its window');
  return withSources(EARLY,async inspect=>{
    let now=Date.parse(EARLY);
    const clock=()=>now;
    const read=()=>inspect(clock);
    const view=await read();
    const deskPath=path.join(dir,'desk.sqlite'), queuePath=path.join(dir,'workflow.sqlite');
    let desk,queue;
    function open(dropResponse) {
      desk=new SandboxDesk(deskPath);
      const adapter={
        create(key,payload) {
          const result=desk.create(key,payload);
          if(dropResponse && payload.customer==='C7') throw Error('Lost response after commit');
          return result;
        },
        lookup:key=>desk.lookup(key)
      };
      queue=new ReviewQueue(queuePath,{desk:adapter,clock,read,allow});
    }
    function close(){ queue?.close(); queue=null; desk?.close(); desk=null; }
    function save(name){
      const record={asOf:new Date(now).toISOString(),historical:historical.historical,
        forecast:view.forecast,...queue.snapshot(),destinationCount:desk.count()};
      fs.writeFileSync(path.join(dir,name+'.html'),render(record),{flag:'wx'});
      // Keep the in-memory audit intact. Export only structured event fields.
      const events=record.events.map(({seq,at,actor,event,key})=>({seq,at,actor,event,key}));
      fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify({...record,events},null,2)+'\n',{flag:'wx'});
      return record;
    }
    try {
      open(true);
      const candidates=view.forecast.cases.filter(c=>c.eligible);
      for(const c of candidates) {
        const {key,proposal}=await queue.propose('planner',c.customer);
        now+=30000;
        queue.review('manager',key,proposal.token,true);
        now+=10000;
        const state=await queue.dispatch('dispatcher',key);
        if(state==='DISPATCHING') queue.reconcile('verifier',key);
      }
      save('before-recovery');
      close();
      now+=60000;
      open(false);
      for(const {key} of queue.snapshot().actions) {
        queue.reconcile('verifier',key);
        await queue.dispatch('dispatcher',key); // duplicate delivery exercise
      }
      return save('after-recovery');
    } finally { close(); }
  });
}
if(require.main===module) {
  const dir=process.argv[2];
  if(!dir) throw Error('Usage: node lab/rehearsal.cjs NEW_OUTPUT_DIRECTORY');
  rehearse(dir).then(r=>console.log(JSON.stringify(r.actions,null,2)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={rehearse,allow,withSources};
