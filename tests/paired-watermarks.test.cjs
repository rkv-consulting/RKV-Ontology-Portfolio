'use strict';
// Cycle 03 independent QA: paired orders/support capture watermarks.
// Every case below is hand-labeled inline as [orders minute, support minute]
// with the outcome a reviewer expects. Nothing is read from runs/ and no
// expectation is derived from the store's own comparison logic.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {SnapshotStore}=require('../lab/store.cjs');

const BASE=Date.parse('2026-12-17T09:00:00.000Z');
const TABLES=['snapshots','snapshot_accounts','snapshot_orders','snapshot_heads'];
const at=minute=>new Date(BASE+minute*60000).toISOString();

function workspace(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-paired-watermarks-'));
  const file=path.join(dir,'versions.sqlite');
  const store=new SnapshotStore(file);
  t.after(()=>{store.close(); fs.rmSync(dir,{recursive:true,force:true});});
  return {file,store};
}

// A complete synthetic pair. The top-level capture is the newer feed capture.
function pair([orders,support],{tenant,tag='a',amount=12345,extend=0}={}) {
  const top=Math.max(orders,support);
  const asOf=BASE+top*60000+1000;
  const pin={captured_at:at(top),time_origin:'2026-12-17T00:00:00.000Z',
    orders:{captured_at:at(orders),snapshot_id:`orders-${orders}-${tag}`},
    support:{captured_at:at(support),snapshot_id:`support-${support}-${tag}`}};
  if(tenant) pin.tenant=tenant;
  const row={tenant:tenant ?? 'demo',customer:'C7',resource:'R1',planned:10,due:12,amount,state:'open',ticket:false};
  return {rows:[{...row,id:'K12'},{...row,id:'K9',customer:'C9',ticket:true},
    {...row,id:'K1',amount:250,resource:'R2'}],pin,asOf,validUntil:asOf+3600000+extend};
}

function counts(file) {
  const db=new DatabaseSync(file);
  try {
    return Object.fromEntries(TABLES.map(name=>
      [name,db.prepare(`SELECT count(*) AS n FROM ${name}`).get().n]));
  } finally {db.close();}
}

// Classify one publish from observable state only: thrown or not, where the
// head points afterwards and whether any table grew.
function attempt(store,file,input,tenant='demo') {
  const before={head:store.current(tenant),counts:counts(file)};
  let version,error;
  try {version=store.publish(input);} catch(caught) {error=caught;}
  const after={head:store.current(tenant),counts:counts(file)};
  if(error) {
    assert.deepEqual(after,before,'a held pair must leave the head and every table untouched');
    return {outcome:'HOLD',error};
  }
  assert.equal(after.head,version,'an accepted pair must be the head');
  if(version===before.head) {
    assert.deepEqual(after.counts,before.counts,'a replay must not write rows');
    return {outcome:'REPLAY',version};
  }
  return {outcome:'ADVANCE',version};
}

function expectOutcome(result,expected) {
  assert.equal(result.outcome,expected,
    `expected ${expected}, got ${result.outcome}${result.error ? ': '+result.error.message : ''}`);
}

function seeded(t,prior) {
  const ws=workspace(t);
  const priorInput=pair(prior);
  const first=attempt(ws.store,ws.file,priorInput);
  expectOutcome(first,'ADVANCE');
  return {...ws,priorInput,priorVersion:first.version};
}

const STALE=/stale|rollback/i;
const CONFLICT=/conflict/i;

const cases=[
  {id:'replay-identical-pair',prior:[30,45],incoming:[30,45],expected:'REPLAY'},

  // One feed moves while the pair maximum stays put, in both directions.
  {id:'advance-orders-only-max-unchanged',prior:[30,45],incoming:[40,45],expected:'ADVANCE'},
  {id:'advance-orders-up-to-unchanged-max',prior:[30,45],incoming:[45,45],expected:'ADVANCE'},
  {id:'advance-support-only-max-unchanged',prior:[50,20],incoming:[50,35],expected:'ADVANCE'},
  {id:'advance-support-up-to-unchanged-max',prior:[50,20],incoming:[50,50],expected:'ADVANCE'},

  // The maximum moves.
  {id:'advance-orders-only-max-moves',prior:[30,45],incoming:[60,45],expected:'ADVANCE'},
  {id:'advance-support-only-max-moves',prior:[30,45],incoming:[30,70],expected:'ADVANCE'},
  {id:'advance-both-sides',prior:[30,45],incoming:[60,70],expected:'ADVANCE'},

  // Regressions hidden behind an unchanged maximum.
  {id:'hold-orders-regression-max-unchanged',prior:[30,45],incoming:[25,45],expected:'HOLD',reason:STALE},
  {id:'hold-support-regression-max-unchanged',prior:[50,20],incoming:[50,10],expected:'HOLD',reason:STALE},
  {id:'hold-swapped-feeds-max-unchanged',prior:[30,45],incoming:[45,30],expected:'HOLD',reason:STALE},

  // Regressions that also pull the maximum back.
  {id:'hold-support-regression-max-drops',prior:[30,45],incoming:[30,40],expected:'HOLD',reason:STALE},
  {id:'hold-orders-regression-max-drops',prior:[50,20],incoming:[40,20],expected:'HOLD',reason:STALE},
  {id:'hold-both-sides-regress',prior:[30,45],incoming:[20,40],expected:'HOLD',reason:STALE},

  // One feed regresses while the other advances and raises the maximum.
  {id:'hold-orders-advance-support-regress',prior:[30,45],incoming:[60,40],expected:'HOLD',reason:STALE},
  {id:'hold-support-advance-orders-regress',prior:[30,45],incoming:[20,70],expected:'HOLD',reason:STALE},

  // Same capture times, different content.
  {id:'hold-same-times-changed-row',prior:[30,45],incoming:[30,45],change:{amount:12346},expected:'HOLD',reason:CONFLICT},
  {id:'hold-same-times-changed-feed-id',prior:[30,45],incoming:[30,45],change:{tag:'b'},expected:'HOLD',reason:CONFLICT},
  {id:'hold-same-times-extended-validity',prior:[30,45],incoming:[30,45],change:{extend:1},expected:'HOLD',reason:CONFLICT},
];

for(const c of cases) {
  test(`${c.id}: [${c.prior}] then [${c.incoming}] is ${c.expected}`,t=>{
    const {store,file,priorInput,priorVersion}=seeded(t,c.prior);
    const incoming=pair(c.incoming,c.change);
    const result=attempt(store,file,incoming);
    expectOutcome(result,c.expected);
    if(c.expected==='HOLD') {
      assert.match(result.error.message,c.reason);
      assert.equal(store.current('demo'),priorVersion);
    }
    if(c.expected==='REPLAY') assert.equal(result.version,priorVersion);
    if(c.expected==='ADVANCE') {
      assert.notEqual(result.version,priorVersion);
      assert.deepEqual(store.load('demo',result.version),incoming);
    }
    assert.deepEqual(store.load('demo',priorVersion),priorInput,'the prior version must stay loadable and intact');
  });
}

// A pair with exactly one feed capture missing is incomplete. The other feed
// being present and the top-level capture being plausible must not rescue it.
function partialPair(missing,shape,times) {
  const input=pair(times);
  if(shape==='feed-absent') delete input.pin[missing];
  else if(shape==='capture-absent') delete input.pin[missing].captured_at;
  else input.pin[missing].captured_at=null;
  return input;
}

const partials=[];
for(const missing of ['orders','support'])
  for(const shape of ['feed-absent','capture-absent','capture-null'])
    partials.push({missing,shape});

for(const {missing,shape} of partials) {
  test(`hold-partial on an empty store: ${missing} ${shape}, other feed present`,t=>{
    const {store,file}=workspace(t);
    const result=attempt(store,file,partialPair(missing,shape,[35,50]));
    expectOutcome(result,'HOLD');
    assert.equal(store.current('demo'),null);
    assert.deepEqual(counts(file),Object.fromEntries(TABLES.map(name=>[name,0])));
  });

  test(`hold-partial after [30,45]: ${missing} ${shape}, other feed present`,t=>{
    const {store,file,priorInput,priorVersion}=seeded(t,[30,45]);
    const result=attempt(store,file,partialPair(missing,shape,[35,50]));
    expectOutcome(result,'HOLD');
    assert.equal(store.current('demo'),priorVersion);
    assert.deepEqual(store.load('demo',priorVersion),priorInput);
    // Control: the same times as a complete pair are a plain advance, so the
    // only reason to hold above is the missing capture.
    expectOutcome(attempt(store,file,pair([35,50])),'ADVANCE');
  });
}

test('hold-partial when the missing feed would otherwise be the older one',t=>{
  const {store,file,priorVersion}=seeded(t,[30,45]);
  // Orders present at 50 and equal to the top-level capture, support missing.
  expectOutcome(attempt(store,file,partialPair('support','feed-absent',[50,35])),'HOLD');
  // Support present at 50 and equal to the top-level capture, orders missing.
  expectOutcome(attempt(store,file,partialPair('orders','feed-absent',[35,50])),'HOLD');
  assert.equal(store.current('demo'),priorVersion);
});

test('the top-level capture must equal the newer feed capture',t=>{
  const {store,file,priorVersion}=seeded(t,[30,45]);
  const ahead=pair([35,50]);
  ahead.pin.captured_at=at(55);
  ahead.asOf=BASE+55*60000+1000;
  expectOutcome(attempt(store,file,ahead),'HOLD');
  const behind=pair([35,50]);
  behind.pin.captured_at=at(40);
  expectOutcome(attempt(store,file,behind),'HOLD');
  assert.equal(store.current('demo'),priorVersion);
});

test('an accepted version cannot be republished after either feed has moved on',t=>{
  const {store,file}=workspace(t);
  const a=attempt(store,file,pair([30,45]));
  expectOutcome(a,'ADVANCE');
  const b=attempt(store,file,pair([40,45]));
  expectOutcome(b,'ADVANCE');
  const backToA=attempt(store,file,pair([30,45]));
  expectOutcome(backToA,'HOLD');
  assert.match(backToA.error.message,STALE);
  const replayB=attempt(store,file,pair([40,45]));
  expectOutcome(replayB,'REPLAY');
  assert.equal(replayB.version,b.version);
  const c=attempt(store,file,pair([40,50]));
  expectOutcome(c,'ADVANCE');
  expectOutcome(attempt(store,file,pair([40,45])),'HOLD');
  expectOutcome(attempt(store,file,pair([30,45])),'HOLD');
  assert.equal(store.current('demo'),c.version);
  assert.deepEqual(store.load('demo',a.version),pair([30,45]));
  assert.deepEqual(store.load('demo',b.version),pair([40,45]));
  assert.equal(counts(file).snapshots,3);
});

test('a replay with a later read time keeps the version and the original read',t=>{
  const {store,file,priorInput,priorVersion}=seeded(t,[30,45]);
  const reread={...pair([30,45]),asOf:priorInput.asOf+60000};
  const result=attempt(store,file,reread);
  expectOutcome(result,'REPLAY');
  assert.equal(result.version,priorVersion);
  assert.equal(store.load('demo',priorVersion).asOf,priorInput.asOf);
});

test('watermarks are kept per tenant',t=>{
  const {store,file,priorVersion}=seeded(t,[60,70]);
  const first=attempt(store,file,pair([30,45],{tenant:'other'}),'other');
  expectOutcome(first,'ADVANCE');
  const regress=attempt(store,file,pair([25,45],{tenant:'other'}),'other');
  expectOutcome(regress,'HOLD');
  assert.match(regress.error.message,STALE);
  expectOutcome(attempt(store,file,pair([35,45],{tenant:'other'}),'other'),'ADVANCE');
  assert.equal(store.current('demo'),priorVersion);
  expectOutcome(attempt(store,file,pair([60,65])),'HOLD');
});

for(const [fixed,next] of [['orders',[2,1]],['support',[3,0]]]) {
  test('unchanged '+fixed+' must retain its manifest when peer advances',t=>{
    const {store,file,priorVersion}=seeded(t,[2,0]);
    const changed=pair(next);
    changed.pin[fixed].snapshot_id='replacement';
    const before=counts(file);
    assert.throws(()=>store.publish(changed),/unchanged feed/i);
    assert.equal(store.current('demo'),priorVersion);
    assert.deepEqual(counts(file),before);
    assert.notEqual(store.publish(pair(next)),priorVersion);
  });
}

for(const [field,mutate] of [
  ['amount',rows=>rows[0].amount++],
  ['customer',rows=>rows[0].customer='C8'],
  ['resource',rows=>rows[0].resource='R2'],
  ['omission',rows=>rows.pop()],
  ['new order',rows=>rows.push({...rows[0],id:'K99'})],
]) test('support advance cannot hide changed order '+field,t=>{
  const {store,file,priorVersion}=seeded(t,[2,0]);
  const next=pair([2,1]), before=counts(file);
  mutate(next.rows);
  assert.throws(()=>store.publish(next),/unchanged orders/);
  assert.deepEqual(counts(file),before);
  assert.equal(store.current('demo'),priorVersion);
});

test('order advance cannot replace ticket flags even across a gap in joined rows',t=>{
  const {store}=workspace(t);
  const first=pair([2,0]);
  store.publish(first);
  const changed=pair([3,0]);
  changed.rows[1].ticket=false;
  assert.throws(()=>store.publish(changed),/unchanged support/);
  const fewer=pair([3,0]);
  fewer.rows.splice(1,1);
  const head=store.publish(fewer);
  const returning=pair([4,0]);
  returning.rows[1].ticket=false;
  assert.throws(()=>store.publish(returning),/unchanged support/);
  assert.equal(store.current('demo'),head);
});

test('support may change flags and reorder joins, then orders may change price',t=>{
  const {store}=workspace(t);
  store.publish(pair([2,0]));
  const next=pair([2,1]);
  next.rows[1].ticket=false;
  next.rows.reverse();
  store.publish(next);
  const changed=pair([3,1]);
  changed.rows[1].ticket=false;
  changed.rows[0].amount++;
  const version=store.publish(changed);
  assert.deepEqual(store.load('demo',version),changed);
});
