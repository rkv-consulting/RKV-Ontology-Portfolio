'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {start}=require('../mock-feeds/tests/helpers.cjs');
const {SnapshotStore}=require('../lab/store.cjs');
const {createSync}=require('../integrations/http/sync.cjs');
const {bindings,pilot}=require('../lab/pilot.cjs');
const {EARLY}=require('../lab/controls.cjs');

function scratch(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-sync-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

async function sources(t) {
  const file=path.join(scratch(t),'cache.sqlite');
  let store=new SnapshotStore(file), now=Date.parse(EARLY);
  t.after(()=>store.close());
  const requests=[];
  const opts={capturedAt:EARLY,token:'local-demo-token',log:entry=>requests.push(entry)};
  const orders=await start(t,'orders',opts), support=await start(t,'support',opts);
  return {
    requests,
    clock:()=>now,
    get store(){return store;},
    head:()=>store.current('demo'),
    restart(){store.close();store=new SnapshotStore(file);},
    offset(ms){now=Date.parse(EARLY)+ms;},
    replace:(feed,options)=>start(t,feed,{...opts,...options}),
    connect:(extra={})=>createSync({orders,support,token:opts.token,store,ownership:bindings(9),clock:()=>now,...extra})
  };
}

test('sync coalesces reads, isolates returned evidence, and reopens a verified SQLite snapshot',async t=>{
  const env=await sources(t), sync=env.connect();
  const [a,b]=await Promise.all([sync.read(),sync.read()]);
  assert.deepEqual(a,b);
  assert.equal(a.version,env.head());
  assert.equal(env.requests.length,6);
  assert.deepEqual(sync.metrics(),{imports:1,versionChecks:1,hit:0,reloaded:0});
  a.context.pin.orders.snapshot_id='modified';
  a.forecast.cases[0].orderIds.length=0;
  const warm=await Promise.all(Array.from({length:25},()=>sync.read()));
  for(const view of warm) assert.deepEqual(view,b);
  assert.equal(env.requests.length,8);
  env.restart();
  const restored=env.connect();
  assert.deepEqual(await restored.read(),b);
  assert.deepEqual(restored.metrics(),{imports:0,versionChecks:1,hit:1,reloaded:1});
  assert.equal(env.requests.length,10);
  for(const entry of env.requests.slice(6)) assert.match(entry,/GET \/version -> 200/);
});

test('independent ownership mismatch stops cold publication and prevents reuse of an existing decision',async t=>{
  const env=await sources(t);
  const ownership=bindings(9);
  ownership.set('K3','C7');
  await assert.rejects(env.connect({ownership}).read(),/Ownership mismatch/);
  assert.equal(env.head(),null);
  const {version}=await env.connect().read();
  await assert.rejects(env.connect({ownership}).read(),/Ownership mismatch/);
  assert.equal(env.head(),version);
});

test('authentication is required before either importing data or reusing a snapshot',async t=>{
  const env=await sources(t);
  await assert.rejects(env.connect({token:undefined}).read(),/401/);
  assert.equal(env.head(),null);
  const {version}=await env.connect().read();
  await assert.rejects(env.connect({token:'wrong-token'}).read(),/401/);
  assert.equal(env.head(),version);
});

test('time advances on cache hits, including review cutoffs, expiry, skew and future clocks',async t=>{
  const env=await sources(t), sync=env.connect();
  const first=await sync.read();
  assert.equal(first.forecast.cases.filter(c=>c.eligible).length,2);
  env.offset(45*60000);
  const later=await sync.read();
  assert.equal(later.version,first.version);
  assert.notEqual(later.fingerprint,first.fingerprint);
  assert.equal(later.forecast.cases.filter(c=>c.eligible).length,0);
  env.offset(3600000);
  await assert.rejects(sync.read(),/Expired/);
  env.offset(-1);
  await assert.rejects(sync.read(),/future/);
  env.offset(0);
  await assert.rejects(env.connect({ageMs:300000}).read(),/Policy changed/);
  const support=await env.replace('support',{capturedAt:new Date(Date.parse(EARLY)-360000).toISOString()});
  await assert.rejects(env.connect({support}).read(),/apart|skew/i);
  assert.equal(env.head(),first.version);
});

test('unsafe endpoint stops fast path even when identifiers and expected checksums match the cache',async t=>{
  const env=await sources(t);
  const {version}=await env.connect().read();
  const orders=await env.replace('orders',{scenario:'misassigned_customer'});
  const other=env.connect({orders});
  await assert.rejects(other.read(),/Unsafe/);
  assert.equal(other.metrics().hit,0);
  assert.equal(env.head(),version);
});

test('changed support capture invalidates cache despite reused snapshot ID and forces a complete pair',async t=>{
  const env=await sources(t);
  const initial=await env.connect().read();
  env.offset(60000);
  const support=await env.replace('support',{capturedAt:new Date(Date.parse(EARLY)+60000).toISOString()});
  const second=env.connect({support});
  const changed=await second.read();
  assert.notEqual(changed.version,initial.version);
  assert.notEqual(changed.fingerprint,initial.fingerprint);
  assert.equal(changed.context.pin.support.snapshot_id,initial.context.pin.support.snapshot_id);
  assert.equal(second.metrics().imports,1);
  assert.equal(env.requests.length,6+2+6);
  await assert.rejects(env.connect().read(),/Stale snapshot rollback/);
  assert.equal(env.head(),changed.version);
});

test('pilot 9 verifies both tickets after a real desk process exit without duplicate creates',async t=>{
  const dir=path.join(scratch(t),'run');
  const report=await pilot(dir,9);
  const {metrics:m}=report;
  assert.equal(m.crashRecovered,true);
  assert.equal(m.coldRequests,6);
  assert.equal(m.requests,10);
  assert.equal(m.restartRequests,2);
  assert.equal(m.additionalWarmRequests,10);
  assert.equal(m.ticketPosts,2);
  assert.equal(m.receiptCount,2);
  assert.equal(report.destinationCount,2);
  assert.equal(report.actions.every(a=>a.state==='VERIFIED'),true);
  assert.deepEqual(report.outcomes,[]);
  const initial=JSON.parse(fs.readFileSync(path.join(dir,'uncertain.json'),'utf8'));
  assert.equal(initial.actions.filter(a=>a.state==='UNKNOWN').length,1);
});

test('independent binding changes invalidate a warm decision at the exact effective instant',async t=>{
  const {registry}=require('../lab/ownership.cjs');
  const env=await sources(t), now=Date.parse(EARLY);
  const entries=[...bindings(9)].map(([id,customer])=>({
    tenant:'demo',id,customer,revision:'v1',from:now,to:now+60000
  }));
  const next=entries.map(r=>({...r,revision:'v2',from:r.to,to:r.to+60000}));
  next[0].customer='C999';
  assert.throws(()=>registry([...entries,entries[0]]),/Ambiguous/);
  const sync=env.connect({ownership:registry([...entries,...next])});
  const first=await sync.read();
  env.offset(59999);
  assert.equal((await sync.read()).version,first.version);
  env.offset(60000);
  await assert.rejects(sync.read(),/Ownership mismatch/);
  assert.equal(env.head(),first.version);
  env.offset(120000);
  await assert.rejects(sync.read(),/Missing effective/);
});

test('a reused registry revision cannot hide changed K3 ownership in memory or after restart',async t=>{
  const env=await sources(t), links=bindings(9);
  const ownership=()=>({links,revision:'a'.repeat(64),expires:Date.parse(EARLY)+60000});
  const sync=env.connect({ownership}), first=await sync.read();
  assert.equal(links.get('K3'),'C9');
  links.set('K3','C7');
  await assert.rejects(sync.read(),/Ownership mismatch/);
  env.restart();
  await assert.rejects(env.connect({ownership}).read(),/Ownership mismatch/);
  assert.equal(env.head(),first.version);
  links.set('K3','C9');
  assert.equal((await env.connect({ownership}).read()).version,first.version);
});

test('a revision-only change needs a new source capture',async t=>{
  const env=await sources(t);
  let revision='a'.repeat(64);
  const ownership=()=>({links:bindings(9),revision,expires:Date.parse(EARLY)+60000});
  const sync=env.connect({ownership}), first=await sync.read();
  revision='b'.repeat(64);
  await assert.rejects(sync.read(),/conflict/i);
  assert.equal(env.head(),first.version);
});

test('an ownership change during refresh blocks publication even with the same revision',async t=>{
  const env=await sources(t), links=bindings(9);
  const ownership=()=>({links,revision:'a'.repeat(64),expires:Date.parse(EARLY)+60000});
  const sync=env.connect({ownership});
  const pending=sync.read();
  links.set('K3','C7');
  await assert.rejects(pending,/Ownership changed during read/);
  assert.ok(!env.head());
});

test('legacy revision-only pins hold until fresh captures and recover once',async t=>{
  const donor=await sources(t), env=await sources(t);
  const revision='a'.repeat(64);
  const ownership=()=>({links:bindings(9),revision,expires:Date.parse(EARLY)+300000});
  const first=await donor.connect({ownership}).read();
  const legacy=donor.store.load('demo',first.version);
  legacy.pin.linkDigest=revision;
  const prior=env.store.publish(legacy);
  env.restart();
  await assert.rejects(env.connect({ownership}).read(),/conflict/i);
  assert.equal(env.head(),prior);
  env.offset(60000);
  const opts={capturedAt:new Date(Date.parse(EARLY)+60000).toISOString()};
  const orders=await env.replace('orders',opts),support=await env.replace('support',opts);
  const sync=env.connect({ownership,orders,support});
  const next=await sync.read();
  assert.notEqual(next.version,prior);
  assert.equal((await sync.read()).version,next.version);
  assert.equal(sync.metrics().imports,1);
});

for(const advance of [false,true]) test('K3 reassignment needs complete '+
  (advance?'advanced':'unchanged')+' support and matching ownership',async t=>{
  const env=await sources(t), links=bindings(9);
  const ownership=()=>({links,revision:'a'.repeat(64),expires:Date.parse(EARLY)+300000});
  const first=await env.connect({ownership}).read();
  env.offset(60000);
  const opts={dataset:'incident-reassigned',capturedAt:new Date(Date.parse(EARLY)+60000).toISOString()};
  const supportOpts=advance ? opts : {};
  const orders=await env.replace('orders',opts),support=await env.replace('support',supportOpts);
  const sync=env.connect({ownership,orders,support});
  await assert.rejects(sync.read(),/Ownership mismatch/);
  assert.equal(env.head(),first.version);
  links.set('K3','C7');
  const partial=await env.replace('support',{...supportOpts,scenario:'missing_record'});
  await assert.rejects(env.connect({ownership,orders,support:partial}).read(),/support incomplete, missing/);
  assert.equal(env.head(),first.version);
  const next=await sync.read();
  assert.notEqual(next.version,first.version);
  assert.deepEqual(next.forecast.cases.filter(c=>c.orderIds.includes('K3')).map(c=>c.customer),['C7']);
  assert.equal((await sync.read()).version,next.version);
  assert.equal(sync.metrics().imports,1);
});

for(const lag of [true,false]) test('K3 reassignment invalidates approval through restart with '+
  (lag?'lagging':'updated')+' feeds',async t=>{
  const {ReviewQueue}=require('../lab/queue.cjs');
  const env=await sources(t), links=bindings(9);
  const ownership=()=>({links,revision:'a'.repeat(64),expires:Date.parse(EARLY)+300000});
  const file=path.join(scratch(t),'review.sqlite');
  let sync=env.connect({ownership}), writes=0;
  const open=()=>new ReviewQueue(file,{
    read:()=>sync.read(),clock:env.clock,
    allow:(actor,role)=>actor===role,isCurrent:v=>env.head()===v,
    desk:{async create(){writes++;}}
  });
  let queue=open();
  t.after(()=>queue.close());
  const {key,proposal}=await queue.propose('propose','C9');
  assert.ok(proposal.payload.orderIds.includes('K3'));
  queue.review('approve',key,proposal.token,true);
  const sibling=await queue.propose('propose','C7');
  assert.equal(sibling.proposal.evidence.snapshotVersion,proposal.evidence.snapshotVersion);
  queue.review('approve',sibling.key,sibling.proposal.token,true);
  links.set('K3','C7');
  env.offset(60000);
  if(lag) {
    await assert.rejects(queue.dispatch('dispatch',key),/Ownership mismatch/);
  } else {
    const opts={dataset:'incident-reassigned',capturedAt:new Date(Date.parse(EARLY)+60000).toISOString()};
    const orders=await env.replace('orders',opts),support=await env.replace('support',opts);
    sync=env.connect({ownership,orders,support});
    assert.equal(await queue.dispatch('dispatch',key),'BLOCKED');
  }
  assert.equal(writes,0);
  queue.close();
  env.restart();
  links.set('K3','C9');
  sync=env.connect({ownership});
  queue=open();
  if(lag) assert.equal(await queue.dispatch('dispatch',sibling.key),'BLOCKED');
  const state=await queue.dispatch('dispatch',key);
  assert.equal(writes,0);
  assert.equal(state,'BLOCKED');
});

test('manifest advances between import and publication, then dispatcher restarts',async t=>{
  const {ReviewQueue}=require('../lab/queue.cjs');
  const env=await sources(t);
  let sync=env.connect(),writes=0;
  const file=path.join(scratch(t),'queue.sqlite');
  const open=()=>new ReviewQueue(file,{
    read:()=>sync.read(),clock:env.clock,allow:(actor,role)=>actor===role,
    isCurrent:v=>env.head()===v,desk:{async create(){writes++;}}
  });
  let queue=open();
  t.after(()=>queue.close());
  const {key,proposal}=await queue.propose('propose','C9');
  queue.review('approve',key,proposal.token,true);
  const oldHead=env.head();
  env.offset(60000);
  const replacement=ms=>env.replace('orders',{capturedAt:new Date(Date.parse(EARLY)+ms).toISOString()});
  const first=await replacement(30000),second=await replacement(60000);
  let reads=0;
  const proxy=require('node:http').createServer(async(req,res)=>{
    if(req.url==='/version') reads++;
    const upstream=reads>=2?second:first;
    const reply=await fetch(upstream+req.url,{headers:{authorization:req.headers.authorization}});
    res.writeHead(reply.status,{'content-type':'application/json'});
    res.end(await reply.text());
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  t.after(()=>proxy.close());
  sync=env.connect({orders:'http://127.0.0.1:'+proxy.address().port});
  await assert.rejects(queue.dispatch('dispatch',key),/Sources changed before publication/);
  assert.equal(reads,2);
  assert.equal(env.head(),oldHead);
  assert.equal(writes,0);
  assert.equal(queue.snapshot().actions[0].state,'QUEUED');
  queue.close();
  env.restart();
  sync=env.connect({orders:second});
  queue=open();
  assert.equal(await queue.dispatch('dispatch',key),'BLOCKED');
  assert.notEqual(env.head(),oldHead);
  assert.equal(writes,0);
});
