'use strict';
// S06-08/10/14 independent QA: ReviewQueue #claim -> #requireCurrent on the real
// paired path (createSync -> SnapshotStore -> ReviewQueue). The first desk create
// is parked on a promise gate. A second, independent reader (its own store
// connection and sync) then publishes the K3 C9->C7 reassignment as head V2.
// The queue's batch lookup was taken at V1 and still matches the second
// approval, so only the claim-time head check can withhold the second send.
//
// Offline and in-process: globalThis.fetch is replaced by a router for two
// fictional loopback origins. Nothing listens and nothing leaves the process.
// No timers or sleeps. Disposable SQLite files in a fresh temp directory.
// Manifests use a separate hash recipe written here, not mock-feeds.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {SnapshotStore}=require('../lab/store.cjs');
const {ReviewQueue}=require('../lab/queue.cjs');
const {createSync}=require('../integrations/http/sync.cjs');

const ORDERS='http://127.0.0.1:41911', SUPPORT='http://127.0.0.1:41912';
const TOKEN='s06-current-claim-token';
const ORIGIN='2026-12-17T00:00:00.000Z';
const T0=Date.parse('2026-12-17T09:00:00.000Z');
const T1=T0+60000;
const iso=ms=>new Date(ms).toISOString();
const atHour=h=>iso(Date.parse(ORIGIN)+h*3600000);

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
function ordersFeed(label,capturedAt,tuples,changed=[]) {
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

function offline(t) {
  const original=globalThis.fetch;
  const state={[ORDERS]:null,[SUPPORT]:null};
  const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  globalThis.fetch=async(input,init={})=>{
    const url=new URL(String(input));
    const feed=state[url.origin];
    if(!feed) throw TypeError('fetch failed: no offline route for '+url.origin);
    if(init.headers?.authorization!=='Bearer '+TOKEN) return new Response('{}',{status:401});
    const {manifest:m,items}=feed;
    if(url.pathname==='/manifest') return json(m);
    if(url.pathname==='/version') {
      const {feed:f,tenant,snapshot_id,batch_id,captured_at,time_origin,expected_count,content_sha256}=m;
      return json({feed:f,tenant,snapshot_id,batch_id,captured_at,time_origin,expected_count,content_sha256,
        ...(f==='orders'&&{expected_total_cents:m.expected_total_cents}),fast_path:true});
    }
    if(url.pathname===(m.feed==='orders'?'/commitments':'/accounts')) {
      const offset=Number(url.searchParams.get('cursor')??0), limit=Number(url.searchParams.get('limit')??100);
      const end=offset+Math.min(limit,2);
      return json({feed:m.feed,snapshot_id:m.snapshot_id,batch_id:m.batch_id,
        items:items.slice(offset,end),next_cursor:end<items.length?String(end):null});
    }
    return new Response('{}',{status:404});
  };
  t.after(()=>{globalThis.fetch=original;});
  return state;
}

// Receiver that survives queue restarts. Every create attempt is counted
// before deduplication so a replay cannot hide behind one record.
function receiver() {
  const records=new Map(), attempts=[];
  let gate=null;
  return {attempts,records,
    park(){
      const parked=Promise.withResolvers(), release=Promise.withResolvers();
      gate={parked,release};
      return {parked:parked.promise,release:()=>release.resolve()};
    },
    desk(){
      return {
        async create(key,payload,version){
          attempts.push({key,version});
          const g=gate; gate=null;
          if(g) {g.parked.resolve(key); await g.release.promise;}
          if(!records.has(key)) records.set(key,{key,id:'TKT-'+(records.size+1),payload:structuredClone(payload)});
        },
        lookup(key){return records.get(key)??null;}
      };
    }};
}

function lab(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-s06-claim-'));
  const net=offline(t);
  const storeFile=path.join(dir,'versions.sqlite'), queueFile=path.join(dir,'review.sqlite');
  const links=new Map(ORDERS_A.map(([id,c])=>[id,c]));
  const ownership=()=>({links,revision:'b'.repeat(64),expires:T0+300000});
  const rx=receiver();
  let now=T0, store=new SnapshotStore(storeFile), sync, queue;
  const extra=[];
  const env={rx,links,
    get store(){return store;}, get queue(){return queue;},
    at(ms){now=ms;},
    connect(){sync=createSync({orders:ORDERS,support:SUPPORT,token:TOKEN,store,ownership,clock:()=>now});},
    get sync(){return sync;},
    openQueue(){
      queue=new ReviewQueue(queueFile,{read:()=>sync.read(),clock:()=>now,
        allow:(actor,role)=>actor===role,isCurrent:v=>store.current('demo')===v,desk:rx.desk()});
    },
    // An independent reader: its own store connection and its own sync.
    secondReader(){
      const s=new SnapshotStore(storeFile); extra.push(s);
      return {store:s,sync:createSync({orders:ORDERS,support:SUPPORT,token:TOKEN,store:s,ownership,clock:()=>now})};
    },
    secondDispatcher(){
      const reader=env.secondReader();
      const peer=new ReviewQueue(queueFile,{read:()=>reader.sync.read(),clock:()=>now,
        allow:(actor,role)=>actor===role,isCurrent:v=>reader.store.current('demo')===v,desk:rx.desk()});
      extra.push(peer);
      return peer;
    },
    restart(){queue.close();store.close();store=new SnapshotStore(storeFile);env.connect();env.openQueue();},
    state:key=>queue.snapshot().actions.find(a=>a.key===key).state,
    events:key=>queue.snapshot().events.filter(e=>e.key===key).map(e=>e.event)};
  t.after(()=>{queue?.close();store.close();for(const s of extra) s.close();fs.rmSync(dir,{recursive:true,force:true});});
  net[ORDERS]=ordersFeed('a',T0,ORDERS_A);
  net[SUPPORT]=supportFeed('a',T0);
  env.net=net;
  env.connect();
  env.openQueue();
  return env;
}

async function approvedOnA(env) {
  const view=await env.sync.read();
  const v1=env.store.current('demo');
  assert.equal(view.version,v1);
  const c9=await env.queue.propose('propose','C9'), c7=await env.queue.propose('propose','C7');
  assert.ok(c9.proposal.payload.orderIds.includes('K3'));
  assert.ok(!c7.proposal.payload.orderIds.includes('K3'));
  env.queue.review('approve',c9.key,c9.proposal.token,true);
  env.queue.review('approve',c7.key,c7.proposal.token,true);
  return {v1,c9:c9.key,c7:c7.key,c7Proposal:c7.proposal};
}

function publishReassignment(env) {
  env.links.set('K3','C7');
  env.at(T1);
  env.net[ORDERS]=ordersFeed('b',T1,ORDERS_B,['K3']);
  env.net[SUPPORT]=supportFeed('b',T1);
}

test('S06-08/10/14: parked first send, second reader publishes K3 move, second send withheld; restart reconciles without replay',async t=>{
  const env=lab(t);
  const {v1,c9,c7,c7Proposal}=await approvedOnA(env);
  assert.deepEqual([env.state(c9),env.state(c7)],['QUEUED','QUEUED']);

  // Batch reads V1 once, claims C9 and parks inside the destination create.
  const gate=env.rx.park();
  const batch=env.queue.dispatchBatch('dispatch',[c9,c7]);
  assert.equal(await gate.parked,c9);
  assert.equal(env.state(c9),'DISPATCHING');
  assert.equal(env.state(c7),'QUEUED');

  // Second reader publishes the regenerated K3 reassignment while C9 is in flight.
  publishReassignment(env);
  const reader=env.secondReader();
  const v2=(await reader.sync.read()).version;
  assert.notEqual(v2,v1);
  assert.equal(reader.store.current('demo'),v2);
  assert.equal(env.store.current('demo'),v2,'queue-side store connection observes the new head');
  assert.deepEqual(reader.store.trace('demo',v2,'C7').map(x=>x.id),['K1','K3','K5','K6','K9']);
  // The stored C7 approval is still exactly what the batch's V1 lookup expects,
  // so the deep-equal recheck in #claim cannot catch this. Only the head check can.
  assert.equal(c7Proposal.evidence.snapshotVersion,v1);
  assert.ok(!c7Proposal.payload.orderIds.includes('K3'));

  gate.release();
  await assert.rejects(batch,/Snapshot unavailable or superseded/);
  assert.deepEqual(env.rx.attempts,[{key:c9,version:v1}],'exactly one authorized prior write, second send withheld');
  assert.equal(env.state(c9),'DISPATCHING');
  assert.equal(env.state(c7),'QUEUED');
  assert.ok(!env.events(c7).includes('DISPATCHING'));
  assert.ok(env.events(c9).includes('ACKNOWLEDGED'));

  // Restart: reopen store, sync and queue on the same files.
  env.restart();
  assert.equal(env.store.current('demo'),v2);
  assert.equal(env.state(c9),'DISPATCHING');
  assert.equal(env.state(c7),'QUEUED');
  assert.equal(await env.queue.reconcileAsync('verify',c9),'VERIFIED');
  assert.equal(env.rx.attempts.length,1,'readback does not resend');

  // Subsequent healthy recheck at V2: C9 is not replayed, stale C7 is blocked.
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['VERIFIED','BLOCKED']);
  assert.deepEqual(env.rx.attempts,[{key:c9,version:v1}],'no replay after restart');
  assert.deepEqual([...env.rx.records.keys()],[c9]);
  assert.deepEqual(env.events(c7),['PROPOSED','QUEUED','BLOCKED']);
  const last=env.queue.snapshot().events.filter(e=>e.key===c7).at(-1);
  assert.match(last.detail,/Authority, evidence, policy or deadline changed/);
  // Idempotent: a further recheck changes nothing.
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['VERIFIED','BLOCKED']);
  assert.equal(env.rx.attempts.length,1);
});

test('control: without a concurrent publish the same parked batch sends both at V1',async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const gate=env.rx.park();
  const batch=env.queue.dispatchBatch('dispatch',[c9,c7]);
  assert.equal(await gate.parked,c9);
  gate.release();
  assert.deepEqual(await batch,['DISPATCHING','DISPATCHING']);
  assert.deepEqual(env.rx.attempts,[{key:c9,version:v1},{key:c7,version:v1}]);
});

for(const lag of [false,true])
test(`second dispatcher sees K3 reassignment while C9 is in flight, ownership lag=${lag}`,async t=>{
  const env=lab(t);
  const {v1,c9,c7}=await approvedOnA(env);
  const peer=env.secondDispatcher();
  const gate=env.rx.park();
  const batch=env.queue.dispatchBatch('dispatch',[c9,c7]);
  try {
    assert.equal(await gate.parked,c9);
    publishReassignment(env);
    if(lag) {
      env.links.set('K3','C9');
      await assert.rejects(peer.dispatchBatch('dispatch',[c9,c7]),/Ownership mismatch/);
      assert.equal(env.store.current('demo'),v1);
      assert.equal(env.store.rejections().ownership_conflict,1);
    } else {
      assert.deepEqual(await peer.dispatchBatch('dispatch',[c9,c7]),['DISPATCHING','BLOCKED']);
      assert.notEqual(env.store.current('demo'),v1);
    }
    assert.deepEqual(env.events(c7),['PROPOSED','QUEUED','BLOCKED']);
    assert.equal(env.rx.records.size,0);
  } finally {
    gate.release();
  }
  assert.deepEqual(await batch,['DISPATCHING','BLOCKED']);
  env.restart();
  assert.equal(await env.queue.reconcileAsync('verify',c9),'VERIFIED');
  assert.deepEqual(await env.queue.dispatchBatch('dispatch',[c9,c7]),['VERIFIED','BLOCKED']);
  assert.deepEqual(env.rx.attempts,[{key:c9,version:v1}]);
  assert.deepEqual([...env.rx.records.keys()],[c9]);
});
