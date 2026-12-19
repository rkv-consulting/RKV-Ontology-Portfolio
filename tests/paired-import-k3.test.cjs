'use strict';
// S06-01/02/03 independent QA: the real paired import path (createSync ->
// readFeed -> verifyPair -> SnapshotStore -> ReviewQueue) with K3 moved from
// C9 to C7 under a regenerated, internally consistent manifest.
//
// Offline and in-process. globalThis.fetch is replaced for the duration of each
// test by a router that answers two fictional loopback origins. Nothing listens
// on a port and nothing leaves the process. SQLite files live in a fresh temp
// directory per test. Manifests and expected engine rows are written here by
// hand and with a separate hash recipe. Neither comes from mock-feeds,
// verify.cjs or the store's own comparison logic.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {SnapshotStore}=require('../lab/store.cjs');
const {ReviewQueue}=require('../lab/queue.cjs');
const {createSync}=require('../integrations/http/sync.cjs');

const ORDERS='http://127.0.0.1:41901', SUPPORT='http://127.0.0.1:41902';
const TOKEN='s06-offline-token';
const ORIGIN='2026-12-17T00:00:00.000Z';
const T0=Date.parse('2026-12-17T09:00:00.000Z');
const T1=T0+60000;
const iso=ms=>new Date(ms).toISOString();
const atHour=h=>iso(Date.parse(ORIGIN)+h*3600000);
const TABLES=['snapshots','snapshot_accounts','snapshot_orders','snapshot_heads'];

// [order, customer, resource, planned hour, due hour, cents, status]
const ORDERS_A=[
  ['K1','C7','R1',10,10,12011,'open'],
  ['K2','C8','R1',10,33,100000,'open'],
  ['K3','C9','R1',10,11,46325,'open'],
  ['K4','C1','R1',10,32,30000,'open'],
  ['K5','C7','R1',10,13,20989,'open'],
  ['K6','C7','R1',10,34,99001,'open'],
  ['K7','C9','R1',10,9,99002,'open'],
  ['K8','C9','R1',10,11,99003,'cancelled'],
  ['K9','C7','R2',10,11,99004,'open']];
const ORDERS_B=ORDERS_A.map(([id,customer,...rest])=>[id,id==='K3'?'C7':customer,...rest]);
const ACCOUNTS=[['C8',true],['C1',false],['C9',false],['C7',false]];

// Expected engine rows, typed out independently of any builder.
const r=(id,customer,resource,planned,due,amount,state,ticket)=>
  ({tenant:'demo',id,customer,resource,planned,due,amount,state,ticket});
const EXPECTED_A=[
  r('K1','C7','R1',10,10,12011,'open',false),
  r('K2','C8','R1',10,33,100000,'open',true),
  r('K3','C9','R1',10,11,46325,'open',false),
  r('K4','C1','R1',10,32,30000,'open',false),
  r('K5','C7','R1',10,13,20989,'open',false),
  r('K6','C7','R1',10,34,99001,'open',false),
  r('K7','C9','R1',10,9,99002,'open',false),
  r('K8','C9','R1',10,11,99003,'cancelled',false),
  r('K9','C7','R2',10,11,99004,'open',false)];
const EXPECTED_B=[
  r('K1','C7','R1',10,10,12011,'open',false),
  r('K2','C8','R1',10,33,100000,'open',true),
  r('K3','C7','R1',10,11,46325,'open',false),
  r('K4','C1','R1',10,32,30000,'open',false),
  r('K5','C7','R1',10,13,20989,'open',false),
  r('K6','C7','R1',10,34,99001,'open',false),
  r('K7','C9','R1',10,9,99002,'open',false),
  r('K8','C9','R1',10,11,99003,'cancelled',false),
  r('K9','C7','R2',10,11,99004,'open',false)];
const LINKS_A=new Map(ORDERS_A.map(([id,c])=>[id,c]));

// Separate hash recipe: sorted field names, records sorted by ID.
const sha=text=>createHash('sha256').update(text).digest('hex');
const canon=o=>JSON.stringify(Object.fromEntries(Object.keys(o).sort().map(k=>[k,o[k]])));
function manifestFor(feed,label,capturedAt,records) {
  const key=feed==='orders'?'order_id':'customer_id';
  const sorted=[...records].sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);
  const m={feed,tenant:'demo',snapshot_id:`${feed}-${label}-snap`,batch_id:`${feed}-${label}-batch`,
    captured_at:iso(capturedAt),time_origin:ORIGIN,expected_count:records.length,
    expected_ids:records.map(x=>x[key]),
    content_sha256:sha('['+sorted.map(canon).join(',')+']'),
    expected_checksums:Object.fromEntries(records.map(x=>[x[key],sha(canon(x))]))};
  if(feed==='orders') m.expected_total_cents=records.reduce((s,x)=>s+x.amount_cents,0);
  return m;
}
function ordersFeed(label,capturedAt,tuples,{changed=[]}={}) {
  const items=tuples.map(([order_id,customer_id,resource_id,p,d,amount_cents,status],i)=>({
    order_id,customer_id,resource_id,planned_completion_at:atHour(p),promised_deadline_at:atHour(d),
    amount_cents,currency:'USD',status,
    updated_at:iso(changed.includes(order_id)?capturedAt-1000:T0-(i+1)*900000)}));
  return {manifest:manifestFor('orders',label,capturedAt,items),items};
}
function supportFeed(label,capturedAt) {
  const items=ACCOUNTS.map(([customer_id,open],i)=>({customer_id,organization_id:'demo',
    ticket_status:open?'open':'none',updated_at:iso(T0-(i+1)*900000)}));
  return {manifest:manifestFor('support',label,capturedAt,items),items};
}

// In-process router standing in for both loopback feeds.
function offline(t) {
  const original=globalThis.fetch;
  const state={[ORDERS]:null,[SUPPORT]:null}, interrupt={[ORDERS]:false,[SUPPORT]:false};
  const log=[];
  const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  globalThis.fetch=async(input,init={})=>{
    const url=new URL(String(input));
    const origin=url.origin, feed=state[origin];
    if(!feed) throw TypeError('fetch failed: no offline route for '+origin);
    if(init.headers?.authorization!=='Bearer '+TOKEN) return new Response('{}',{status:401});
    log.push(`${origin===ORDERS?'orders':'support'} ${url.pathname}`);
    const {manifest:m,items}=feed;
    if(url.pathname==='/manifest') return json(m);
    if(url.pathname==='/version') {
      const {feed:f,tenant,snapshot_id,batch_id,captured_at,time_origin,expected_count,content_sha256}=m;
      return json({feed:f,tenant,snapshot_id,batch_id,captured_at,time_origin,expected_count,content_sha256,
        ...(f==='orders'&&{expected_total_cents:m.expected_total_cents}),fast_path:true});
    }
    if(url.pathname===(m.feed==='orders'?'/commitments':'/accounts')) {
      // Connection drops after the manifest was served: a half-read pair.
      if(interrupt[origin]===true) throw TypeError('fetch failed: simulated connection reset');
      const offset=Number(url.searchParams.get('cursor')??0), limit=Number(url.searchParams.get('limit')??100);
      const end=offset+Math.min(limit,2);
      if(offset===2 && interrupt[origin]==='late') throw TypeError('simulated second page reset');
      if(offset===2 && interrupt[origin]==='switch') return json({
        feed:m.feed,snapshot_id:'changed-on-page-two',batch_id:m.batch_id,
        items:items.slice(offset,end),next_cursor:end<items.length?String(end):null});
      return json({feed:m.feed,snapshot_id:m.snapshot_id,batch_id:m.batch_id,
        items:items.slice(offset,end),next_cursor:end<items.length?String(end):null});
    }
    return new Response('{}',{status:404});
  };
  t.after(()=>{globalThis.fetch=original;});
  return {state,interrupt,log};
}

function counts(file) {
  const db=new DatabaseSync(file);
  try {return Object.fromEntries(TABLES.map(n=>[n,db.prepare(`SELECT count(*) AS n FROM ${n}`).get().n]));}
  finally {db.close();}
}

function lab(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-s06-pair-'));
  const net=offline(t);
  const storeFile=path.join(dir,'versions.sqlite'), queueFile=path.join(dir,'review.sqlite');
  let now=T0, store=new SnapshotStore(storeFile), queue, writes=0;
  const links=new Map(LINKS_A);
  const ownership=()=>({links,revision:'a'.repeat(64),expires:T0+300000});
  let sync;
  const env={net,links,storeFile,
    get store(){return store;}, get queue(){return queue;}, get writes(){return writes;},
    clock:()=>now, at(ms){now=ms;},
    head:()=>store.current('demo'),
    connect(){sync=createSync({orders:ORDERS,support:SUPPORT,token:TOKEN,store,ownership,clock:()=>now});return sync;},
    get sync(){return sync;},
    openQueue(){
      queue=new ReviewQueue(queueFile,{read:()=>sync.read(),clock:()=>now,
        allow:(actor,role)=>actor===role,isCurrent:v=>store.current('demo')===v,
        desk:{async create(){writes++;}}});
      return queue;
    },
    restart(){queue?.close();store.close();store=new SnapshotStore(storeFile);env.connect();env.openQueue();},
    state:key=>queue.snapshot().actions.find(a=>a.key===key).state,
    events:key=>queue.snapshot().events.filter(e=>e.key===key).map(e=>e.event)};
  t.after(()=>{queue?.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  net.state[ORDERS]=ordersFeed('a',T0,ORDERS_A);
  net.state[SUPPORT]=supportFeed('a',T0);
  env.connect();
  env.openQueue();
  return env;
}

// Baseline: head V1 with K3 under C9, two approvals bound to V1.
async function approvedOnA(env) {
  const view=await env.sync.read();
  const v1=env.head();
  assert.equal(view.version,v1);
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A);
  const c9=await env.queue.propose('propose','C9'), c7=await env.queue.propose('propose','C7');
  assert.ok(c9.proposal.payload.orderIds.includes('K3'));
  assert.ok(!c7.proposal.payload.orderIds.includes('K3'));
  env.queue.review('approve',c9.key,c9.proposal.token,true);
  env.queue.review('approve',c7.key,c7.proposal.token,true);
  return {v1,c9:c9.key,c7:c7.key};
}

function reassign(env,{regenerate=true}={}) {
  env.links.set('K3','C7');
  env.at(T1);
  const next=ordersFeed('b',T1,ORDERS_B,{changed:['K3']});
  // Mutant fixture: K3 moved but the source kept the old manifest statement.
  if(!regenerate) next.manifest={...ordersFeed('a',T0,ORDERS_A).manifest,
    snapshot_id:'orders-b-snap',batch_id:'orders-b-batch',captured_at:iso(T1)};
  env.net.state[ORDERS]=next;
  env.net.state[SUPPORT]=supportFeed('b',T1);
}

test('oracle self-check: hand manifests are consistent and the expected rows discriminate K3',()=>{
  const a=ordersFeed('a',T0,ORDERS_A), b=ordersFeed('b',T1,ORDERS_B,{changed:['K3']});
  assert.equal(a.manifest.expected_total_cents,b.manifest.expected_total_cents,'reassignment keeps the control total');
  assert.notEqual(a.manifest.content_sha256,b.manifest.content_sha256);
  assert.notEqual(a.manifest.expected_checksums.K3,b.manifest.expected_checksums.K3);
  assert.equal(a.manifest.expected_checksums.K1,b.manifest.expected_checksums.K1);
  // Killed mutant of the oracle: B rows must not satisfy the A expectation.
  assert.throws(()=>assert.deepEqual(EXPECTED_B,EXPECTED_A));
  assert.deepEqual(EXPECTED_B.filter(x=>x.customer!==EXPECTED_A.find(y=>y.id===x.id).customer).map(x=>x.id),['K3']);
});

test('healthy control: complete regenerated pair advances the trusted head and blocks both stale approvals',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  reassign(env);
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['BLOCKED','BLOCKED']);
  const v2=env.head();
  assert.notEqual(v2,v1);
  assert.deepEqual(env.store.load('demo',v2).rows,EXPECTED_B);
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A,'history is immutable');
  assert.deepEqual(env.store.trace('demo',v2,'C9').map(x=>x.id),['K7','K8']);
  assert.deepEqual(env.store.trace('demo',v2,'C7').map(x=>x.id),['K1','K3','K5','K6','K9']);
  assert.equal(env.writes,0);
  // Restart: the trusted head is reused from SQLite with only version checks.
  env.restart();
  const before=env.net.log.length;
  const view=await env.sync.read();
  assert.equal(view.version,v2);
  assert.deepEqual(env.net.log.slice(before),['orders /version','support /version']);
  assert.deepEqual(env.sync.metrics(),{imports:0,versionChecks:1,hit:1,reloaded:1});
  assert.deepEqual(view.forecast.cases.filter(c=>c.orderIds.includes('K3')).map(c=>c.customer),['C7']);
  for(const key of [c9,c7]) assert.equal(env.state(key),'BLOCKED');
  // A blocked V1 record cannot be silently re-proposed with the changed intent.
  await assert.rejects(env.queue.propose('propose','C7'),/Changed intent needs reconciliation/);
  assert.equal(env.writes,0);
});

for(const mode of [true,'late','switch'])
for(const side of ['support','orders']) test(`half-pair: ${side} ${mode===true?'initial':mode} fault after K3 reassignment keeps V1, defers, then recovers through restart`,async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  reassign(env);
  env.net.interrupt[side==='support'?SUPPORT:ORDERS]=mode;
  const expected=mode==='switch'?/page is from snapshot changed-on-page-two/:
    mode==='late'?/simulated second page reset/:/simulated connection reset/;
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),expected);
  assert.equal(env.head(),v1,'trusted head must not move on a half-read pair');
  assert.deepEqual(counts(env.storeFile),baseline,'no partial snapshot rows');
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A);
  for(const key of [c9,c7]) {
    assert.equal(env.state(key),'QUEUED');
    assert.equal(env.events(key).at(-1),'DEFERRED');
  }
  assert.equal(env.writes,0);
  // While interrupted, even a direct read must refuse to serve V1 evidence.
  await assert.rejects(env.sync.read(),expected);
  // Restart with the source recovered: the full regenerated pair is required.
  env.net.interrupt[ORDERS]=env.net.interrupt[SUPPORT]=false;
  env.restart();
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['BLOCKED','BLOCKED']);
  const v2=env.head();
  assert.notEqual(v2,v1);
  assert.deepEqual(env.store.load('demo',v2).rows,EXPECTED_B);
  assert.equal(env.writes,0);
  assert.equal(env.sync.metrics().imports,1);
});

test('failing mutant: K3 moved without regenerating the manifest is rejected and changes nothing',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  reassign(env,{regenerate:false});
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),/orders record K3 does not match/);
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  for(const key of [c9,c7]) assert.equal(env.state(key),'QUEUED');
  assert.equal(env.writes,0);
});

test('registry lag: regenerated pair moves K3 but owner control still says C9, so V1 approvals are invalidated without a write',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  reassign(env);
  env.links.set('K3','C9');
  await assert.rejects(env.queue.dispatch('dispatch',c9),/Ownership mismatch/);
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  assert.equal(env.state(c9),'BLOCKED');
  assert.equal(env.state(c7),'BLOCKED','sibling approval on the same V1 evidence');
  // The control catches up after restart. V1 approvals stay dead, V2 is trusted.
  env.links.set('K3','C7');
  env.restart();
  const reads=env.net.log.length;
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['BLOCKED','BLOCKED']);
  assert.equal(env.net.log.length,reads,'blocked approvals never trigger a source read');
  assert.equal(env.head(),v1);
  const view=await env.sync.read();
  assert.notEqual(view.version,v1);
  assert.equal(env.head(),view.version);
  assert.deepEqual(env.store.load('demo',view.version).rows,EXPECTED_B);
  for(const key of [c9,c7]) assert.equal(env.state(key),'BLOCKED');
  assert.equal(env.writes,0);
});
