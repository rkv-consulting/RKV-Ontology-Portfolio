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
      if(feed.beforePage) await feed.beforePage(Number(url.searchParams.get('cursor')??0));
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

// S06-17 quarantine evidence: durable, aggregate rejection counters in SQLite.
const ZERO={ownership_conflict:0,malformed_feed:0,checksum_mismatch:0};
function rejectionRows(file) {
  const db=new DatabaseSync(file);
  try {
    return {columns:db.prepare('PRAGMA table_info(sync_rejections)').all().map(c=>c.name),
      rows:db.prepare('SELECT reason,count FROM sync_rejections ORDER BY reason').all().map(r=>({...r}))};
  } finally {db.close();}
}
function breakRecorder(file) {
  // A second connection removes the evidence table: every later record fails.
  const db=new DatabaseSync(file);
  try {db.exec('DROP TABLE sync_rejections');} finally {db.close();}
}
function malform(env) {
  env.links.set('K3','C7');
  env.at(T1);
  const bad=ordersFeed('b',T1,ORDERS_B,{changed:['K3']});
  bad.items=bad.items.map(x=>x.order_id==='K3'?{...x,amount_cents:'46325'}:x);
  env.net.state[ORDERS]={manifest:bad.manifest,items:bad.items};
  env.net.state[SUPPORT]=supportFeed('b',T1);
}
const isFeed=codes=>e=>e?.name==='FeedProblem' && codes.includes(e.code);

test('quarantine control: healthy import and transient faults record no rejection evidence',async t=>{
  const env=lab(t);
  const {c9,c7}=await approvedOnA(env);
  assert.deepEqual(env.store.rejections(),ZERO);
  reassign(env);
  env.net.interrupt[SUPPORT]='late';
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),/simulated second page reset/);
  env.net.interrupt[SUPPORT]='switch';
  await assert.rejects(env.sync.read(),/changed-on-page-two/);
  assert.deepEqual(env.store.rejections(),ZERO,'transient faults are not quarantine evidence');
  env.net.interrupt[SUPPORT]=false;
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['BLOCKED','BLOCKED']);
  assert.deepEqual(env.store.rejections(),ZERO);
});

test('quarantine: ownership conflict is counted durably, keeps V1 and still blocks both approvals',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  reassign(env);
  env.links.set('K3','C9');
  await assert.rejects(env.queue.dispatch('dispatch',c9),e=>e?.constructor?.name==='OwnershipConflict');
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  for(const key of [c9,c7]) assert.equal(env.state(key),'BLOCKED');
  await assert.rejects(env.sync.read(),/Ownership mismatch/);
  env.restart();
  assert.deepEqual(env.store.rejections(),({...ZERO,ownership_conflict:2}),'survives restart');
  assert.equal(env.head(),v1);
  assert.equal(env.writes,0);
});

test('quarantine: checksum mismatch is counted and changes nothing else',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  reassign(env,{regenerate:false});
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),isFeed(['content_mismatch']));
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  for(const key of [c9,c7]) assert.equal(env.state(key),'QUEUED');
  env.restart();
  assert.deepEqual(env.store.rejections(),({...ZERO,checksum_mismatch:1}));
  assert.equal(env.writes,0);
});

test('quarantine: malformed feed record is counted, keeps V1 and defers',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  malform(env);
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),isFeed(['invalid_record']));
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  for(const key of [c9,c7]) {assert.equal(env.state(key),'QUEUED');assert.equal(env.events(key).at(-1),'DEFERRED');}
  env.restart();
  assert.deepEqual(env.store.rejections(),({...ZERO,malformed_feed:1}));
  assert.equal(env.writes,0);
});

for(const kind of ['ownership','checksum','malformed'])
test(`quarantine recording failure (${kind}): original failure type, trusted head and queue outcome are preserved`,async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  breakRecorder(env.storeFile);
  if(kind==='ownership') {reassign(env);env.links.set('K3','C9');}
  else if(kind==='checksum') reassign(env,{regenerate:false});
  else malform(env);
  const expected=kind==='ownership'?e=>e?.constructor?.name==='OwnershipConflict':
    isFeed(kind==='checksum'?['content_mismatch']:['invalid_record']);
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),expected);
  await assert.rejects(env.sync.read(),expected);
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  for(const key of [c9,c7]) assert.equal(env.state(key),kind==='ownership'?'BLOCKED':'QUEUED');
  assert.equal(env.writes,0);
});

test('quarantine evidence holds no payloads, text, URLs or identifiers and stays bounded',async t=>{
  const env=lab(t);
  await approvedOnA(env);
  reassign(env,{regenerate:false});
  await assert.rejects(env.sync.read(),/does not match/);
  env.net.state[ORDERS]=ordersFeed('b',T1,ORDERS_B,{changed:['K3']});
  env.links.set('K3','C9');
  await assert.rejects(env.sync.read(),/Ownership mismatch/);
  const {columns,rows}=rejectionRows(env.storeFile);
  assert.deepEqual(columns,['reason','count']);
  assert.deepEqual(rows,[{reason:'checksum_mismatch',count:1},{reason:'ownership_conflict',count:1}]);
  const bytes=fs.readFileSync(env.storeFile).toString('latin1');
  for(const raw of ['does not match','Ownership mismatch','127.0.0.1','41901',TOKEN,'fingerprint','46325'])
    assert.ok(!bytes.includes(raw),'raw value persisted: '+raw);
  const db=new DatabaseSync(env.storeFile);
  try {
    assert.throws(()=>db.prepare("INSERT INTO sync_rejections VALUES('K3 order',1)").run(),/CHECK/);
    db.prepare("UPDATE sync_rejections SET count=1000000 WHERE reason='checksum_mismatch'").run();
    assert.throws(()=>db.prepare("UPDATE sync_rejections SET count=1000001").run(),/CHECK/);
  } finally {db.close();}
  const store=new SnapshotStore(env.storeFile);
  try {
    store.recordRejection('checksum_mismatch');
    assert.equal(store.rejections().checksum_mismatch,1000000,'saturates at the bound');
    assert.throws(()=>store.recordRejection('K3'),/Unknown rejection reason/);
    assert.equal(Object.keys(store.rejections()).length,3);
  } finally {store.close();}
});

test('quarantine compatibility: a prior store file without the evidence table opens, keeps its head and gains zero counters',async t=>{
  const env=lab(t);
  const {v1}=await approvedOnA(env);
  breakRecorder(env.storeFile);
  env.restart();
  assert.equal(env.head(),v1);
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A);
  assert.deepEqual(env.store.rejections(),ZERO);
  // A store without the recorder (older or alternative backend) still fails closed.
  const legacy={current:t=>env.store.current(t),load:(t,v)=>env.store.load(t,v),publish:p=>env.store.publish(p)};
  const sync=createSync({orders:ORDERS,support:SUPPORT,token:TOKEN,store:legacy,
    ownership:()=>({links:env.links,revision:'a'.repeat(64),expires:T0+300000}),clock:env.clock});
  reassign(env,{regenerate:false});
  await assert.rejects(sync.read(),isFeed(['content_mismatch']));
  assert.equal(env.head(),v1);
});

for(const mode of ['getter','async']) test('recorder '+mode+' failure preserves ownership block',async t=>{
  const env=lab(t), {v1,c9,c7}=await approvedOnA(env);
  const fail=()=>{throw Error('recorder unavailable')};
  Object.defineProperty(env.store,'recordRejection',mode==='getter'?{get:fail}:{value:async()=>fail()});
  reassign(env);
  env.links.set('K3','C9');
  await assert.rejects(env.queue.dispatch('dispatch',c9),/Ownership mismatch/);
  assert.equal(env.head(),v1);
  for(const key of [c9,c7]) assert.equal(env.state(key),'BLOCKED');
  assert.equal(env.writes,0);
});

test('a missing linked account counts once for coalesced refreshes',async t=>{
  const env=lab(t), {v1}=await approvedOnA(env);
  reassign(env);
  const support=env.net.state[SUPPORT];
  support.items=support.items.filter(row=>row.customer_id!=='C7');
  support.manifest=manifestFor('support','b',T1,support.items);
  await Promise.all([1,2].map(()=>assert.rejects(env.sync.read(),isFeed(['missing_account']))));
  assert.equal(env.head(),v1);
  assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:1});
  assert.equal(env.writes,0);
});

// S06-05/06/07 mixed pair: the regenerated B manifest is honest, but the order
// pages carry a stale C9 copy of K3 (duplicate ID) and drop K4 (missing ID).
// The count still matches the manifest, so only ID-level checks can see it.
const DUP_MSG='orders sent K3 more than once', MISSING_MSG='orders incomplete, missing K4';
function mixedOrders(env,{duplicate=true,missing=true}={}) {
  env.links.set('K3','C7');
  env.at(T1);
  const feed=ordersFeed('b',T1,ORDERS_B,{changed:['K3']});
  const staleK3=ordersFeed('a',T0,ORDERS_A).items.find(x=>x.order_id==='K3');
  let items=feed.items;
  if(missing) items=items.filter(x=>x.order_id!=='K4');
  if(duplicate) items=[...items,staleK3];
  env.net.state[ORDERS]={manifest:feed.manifest,items};
  env.net.state[SUPPORT]=supportFeed('b',T1);
  return items;
}
const exactly=(code,message)=>e=>e?.name==='FeedProblem' && e.code===code && e.message===message;
function deferredOnV1(env,{v1,c9,c7},baseline) {
  assert.equal(env.head(),v1,'trusted head must not move');
  assert.deepEqual(counts(env.storeFile),baseline,'no partial snapshot rows');
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A);
  for(const key of [c9,c7]) {assert.equal(env.state(key),'QUEUED');assert.equal(env.events(key).at(-1),'DEFERRED');}
  assert.equal(env.writes,0);
}
async function reconstructB(env,{v1,c9,c7}) {
  env.net.state[ORDERS]=ordersFeed('b',T1,ORDERS_B,{changed:['K3']});
  env.net.state[SUPPORT]=supportFeed('b',T1);
  env.net.interrupt[ORDERS]=env.net.interrupt[SUPPORT]=false;
  env.restart();
  assert.equal(env.head(),v1,'restart alone does not move the head');
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['BLOCKED','BLOCKED']);
  const v2=env.head();
  assert.notEqual(v2,v1);
  assert.deepEqual(env.store.load('demo',v2).rows,EXPECTED_B);
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A,'history is immutable');
  assert.deepEqual(env.store.trace('demo',v2,'C7').map(x=>x.id),['K1','K3','K5','K6','K9']);
  assert.deepEqual(env.store.trace('demo',v2,'C1').map(x=>x.id),['K4'],'missing ID restored');
  assert.equal(env.sync.metrics().imports,1);
  for(const key of [c9,c7]) assert.equal(env.state(key),'BLOCKED','old V1 approvals stay dead');
  assert.equal(env.writes,0);
  return v2;
}

test('mixed-pair oracle: duplicate K3 and missing K4 keep the promised count but not the promised IDs',()=>{
  const env={links:new Map(),at(){},net:{state:{}}};
  const mixed=mixedOrders(env), m=env.net.state[ORDERS].manifest;
  assert.equal(mixed.length,m.expected_count,'count alone cannot detect the mixed fault');
  assert.deepEqual(m.expected_ids,['K1','K2','K3','K4','K5','K6','K7','K8','K9']);
  assert.deepEqual(mixed.map(x=>x.order_id).filter((id,i,a)=>a.indexOf(id)!==i),['K3']);
  assert.deepEqual(m.expected_ids.filter(id=>!mixed.some(x=>x.order_id===id)),['K4']);
  assert.deepEqual(mixed.filter(x=>x.order_id==='K3').map(x=>x.customer_id),['C7','C9'],'fresh and stale K3');
  assert.equal(mixedOrders(env,{missing:false}).length,10);
  assert.equal(mixedOrders(env,{duplicate:false}).length,8);
});

test('mixed pair: simultaneous duplicate and missing IDs fail fast on the duplicate, each fault isolates to its exact ID, healthy B reconstructs after restart',async t=>{
  const env=lab(t);
  const approved=await approvedOnA(env), {c9,c7}=approved;
  const baseline=counts(env.storeFile);
  const steps=[
    [{},'duplicate_record',DUP_MSG],                       // both at once: first fault only
    [{missing:false},'duplicate_record',DUP_MSG],          // duplicate isolated
    [{duplicate:false},'missing_record',MISSING_MSG]];     // missing isolated
  for(const [i,[faults,code,message]] of steps.entries()) {
    mixedOrders(env,faults);
    let seen;
    await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),e=>{seen=e;return exactly(code,message)(e);});
    // Fail-fast: the other ID never appears in the named problem.
    assert.ok(!seen.message.includes(code==='duplicate_record'?'K4':'K3'),'only the first fault is named');
    deferredOnV1(env,approved,baseline);
    assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:2*i+1});
    await assert.rejects(env.sync.read(),exactly(code,message),'a direct read refuses V1 evidence too');
    assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:2*i+2},'each counted failure adds one');
    env.restart();
    assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:2*i+2},'counter survives restart');
    assert.equal(env.head(),approved.v1);
  }
  await reconstructB(env,approved);
  assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:6},'healthy import adds no evidence');
  await assert.rejects(env.queue.propose('propose','C7'),/Changed intent needs reconciliation/);
  assert.equal(env.writes,0);
});

for(const first of ['orders reset','support reset','orders duplicate'])
test(`mixed pair: ${first} surfaces first, preserves V1 and reconstructs after restart`,async t=>{
  const env=lab(t);
  const approved=await approvedOnA(env), {c9,c7}=approved;
  const baseline=counts(env.storeFile);
  mixedOrders(env);
  const transient=first!=='orders duplicate';
  if(first==='orders reset') {
    env.net.interrupt[ORDERS]='late';
    await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),/simulated second page reset/);
  } else {
    // Park both failing pages before releasing either response. The second
    // failure must not replace the first error or add a second rejection.
    const ready=Promise.withResolvers(), release=Promise.withResolvers();
    const parked=new Set();
    const winner=transient?SUPPORT:ORDERS;
    for(const side of [ORDERS,SUPPORT]) {
      env.net.state[side].beforePage=async offset=>{
        if(offset!==(side===ORDERS?8:0)) return;
        parked.add(side);
        if(parked.size===2) ready.resolve();
        await ready.promise;
        if(side!==winner) await release.promise;
      };
    }
    env.net.interrupt[SUPPORT]=true;
    try {
      await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),
        transient?/simulated connection reset/:exactly('duplicate_record',DUP_MSG));
      assert.equal(parked.size,2);
    } finally {
      ready.resolve();
      release.resolve();
      await new Promise(resolve=>setImmediate(resolve));
      for(const side of [ORDERS,SUPPORT]) delete env.net.state[side].beforePage;
    }
  }
  deferredOnV1(env,approved,baseline);
  assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:transient?0:1},'transient faults are not evidence');
  // Restart with the transport healed but the mixed fault still present.
  env.net.interrupt[ORDERS]=env.net.interrupt[SUPPORT]=false;
  env.restart();
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),exactly('duplicate_record',DUP_MSG));
  deferredOnV1(env,approved,baseline);
  assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:transient?1:2});
  await reconstructB(env,approved);
});

test('mixed support: duplicate C9 masks missing C7 until isolated, no partial K3 move',async t=>{
  const env=lab(t);
  const approved=await approvedOnA(env), {c9,c7}=approved;
  const baseline=counts(env.storeFile);
  mixedOrders(env,{missing:false,duplicate:false});
  const support=env.net.state[SUPPORT];
  const healthy=support.items;
  const withoutC7=healthy.filter(x=>x.customer_id!=='C7');
  const c9row=healthy.find(x=>x.customer_id==='C9');
  const mixed=[...withoutC7,{...c9row}];
  assert.equal(mixed.length,support.manifest.expected_count);
  assert.deepEqual(mixed.map(x=>x.customer_id),['C8','C1','C9','C9']);
  let rejected=0;
  for(const [items,code,message] of [
    [mixed,'duplicate_record','support sent C9 more than once'],
    [withoutC7,'missing_record','support incomplete, missing C7'],
    [[{...c9row},c9row,...healthy.filter(x=>x!==c9row)],'duplicate_record','support sent C9 more than once']
  ]) {
    support.items=items;
    await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),exactly(code,message));
    deferredOnV1(env,approved,baseline);
    assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:++rejected});
  }
  await reconstructB(env,approved);
  assert.deepEqual(env.store.rejections(),{...ZERO,malformed_feed:3});
});

// S06-15/18. SQLite ends a ROLLBACK transaction itself. FAIL leaves
// the transaction open and requires explicit cleanup by the store.
for(const [location,trigger,mode] of [
  ['head','BEFORE UPDATE ON snapshot_heads','ROLLBACK'],
  ['K3',"BEFORE INSERT ON snapshot_orders WHEN NEW.id='K3'",'ROLLBACK'],
  ['head','BEFORE UPDATE ON snapshot_heads','FAIL']
])
test(`queue abort: ${mode} at ${location} defers approvals until the healthy retry blocks them`,async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const baseline=counts(env.storeFile);
  assert.deepEqual(env.store.rejections(),ZERO);
  // Install the fault after V1 is published.
  const side=sql=>{const db=new DatabaseSync(env.storeFile);try {db.exec(sql);} finally {db.close();}};
  const message=`injected queue ${location} ${mode}`;
  side(`CREATE TRIGGER inject_fault ${trigger}
    BEGIN SELECT RAISE(${mode},'${message}'); END`);
  reassign(env);
  const original=e=>e instanceof Error && e.message===message;
  const reads=env.net.log.length, imports=env.sync.metrics().imports;
  await assert.rejects(env.queue.dispatchBatch('dispatch',[c9,c7]),original);
  // The failure came after a complete regenerated import, not from a read fault.
  assert.ok(env.net.log.slice(reads).includes('orders /commitments'));
  assert.ok(env.net.log.slice(reads).includes('support /accounts'));
  assert.equal(env.sync.metrics().imports,imports,'nothing was published');
  assert.equal(env.head(),v1,'trusted head must not move');
  assert.deepEqual(counts(env.storeFile),baseline,'no new snapshot, account, order or head row');
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A);
  assert.deepEqual(env.store.rejections(),ZERO,'a storage fault is not quarantine evidence');
  for(const key of [c9,c7]) {
    assert.equal(env.state(key),'QUEUED');
    assert.equal(env.events(key).at(-1),'DEFERRED');
  }
  assert.equal(env.writes,0);
  // The same store connection still fails closed with the original error.
  await assert.rejects(env.sync.read(),original);
  assert.equal(env.head(),v1);
  assert.deepEqual(counts(env.storeFile),baseline);
  assert.equal(env.writes,0);
  // Repair the database, restart, and retry through the queue.
  side('DROP TRIGGER inject_fault');
  env.restart();
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['BLOCKED','BLOCKED']);
  const v2=env.head();
  assert.notEqual(v2,v1);
  assert.deepEqual(env.store.load('demo',v2).rows,EXPECTED_B);
  assert.deepEqual(env.store.load('demo',v1).rows,EXPECTED_A,'history is immutable');
  assert.deepEqual(env.store.trace('demo',v2,'C7').map(x=>x.id),['K1','K3','K5','K6','K9']);
  assert.equal(env.sync.metrics().imports,1);
  for(const key of [c9,c7]) assert.equal(env.state(key),'BLOCKED');
  assert.deepEqual(env.store.rejections(),ZERO);
  assert.equal(env.writes,0);
});
