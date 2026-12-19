'use strict';
// S06-11/12/15/18 independent QA: real SnapshotStore paired publication
// rollback when SQLite fails late while K3 moves from C9 to C7.
//
// Offline, synthetic and disposable. Each case gets a fresh temp SQLite file.
// The failure is a genuine SQLite error raised by a trigger installed from a
// second connection, so the store's own transaction handling is what is under
// test. Expected rows, pins, versions and per-customer trace digests are typed
// or hashed here with a separate canonical-JSON recipe. Nothing is read back
// from the store to build an expectation.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {SnapshotStore}=require('../lab/store.cjs');

const ORIGIN='2026-12-17T00:00:00.000Z';
const T0=Date.parse('2026-12-17T09:00:00.000Z');
const T1=T0+60000;
const iso=ms=>new Date(ms).toISOString();
const TABLES=['snapshots','snapshot_accounts','snapshot_orders','snapshot_heads','sync_rejections'];

// Independent canonical JSON: keys sorted at every object depth, arrays kept.
function canonical(value) {
  if(Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if(value && typeof value==='object')
    return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
const sha=v=>createHash('sha256').update(canonical(v)).digest('hex');

// Hand-written engine rows. Only K3's customer differs between A and B.
const r=(id,customer,resource,planned,due,amount,state,ticket)=>
  ({tenant:'demo',id,customer,resource,planned,due,amount,state,ticket});
const ROWS_A=[
  r('K1','C7','R1',10,10,12011,'open',false),
  r('K2','C8','R1',10,33,100000,'open',true),
  r('K3','C9','R1',10,11,46325,'open',false),
  r('K4','C1','R1',10,32,30000,'open',false),
  r('K5','C7','R1',10,13,20989,'open',false),
  r('K6','C7','R1',10,34,99001,'open',false),
  r('K7','C9','R1',10,9,99002,'open',false),
  r('K8','C9','R1',10,11,99003,'cancelled',false),
  r('K9','C7','R2',10,11,99004,'open',false)];
const ROWS_B=[
  r('K1','C7','R1',10,10,12011,'open',false),
  r('K2','C8','R1',10,33,100000,'open',true),
  r('K3','C7','R1',10,11,46325,'open',false),
  r('K4','C1','R1',10,32,30000,'open',false),
  r('K5','C7','R1',10,13,20989,'open',false),
  r('K6','C7','R1',10,34,99001,'open',false),
  r('K7','C9','R1',10,9,99002,'open',false),
  r('K8','C9','R1',10,11,99003,'cancelled',false),
  r('K9','C7','R2',10,11,99004,'open',false)];

// Hand-written pins shaped like the paired import: orders advance to T1 with a
// new snapshot and checksum, support stays at T0 byte for byte.
const SUPPORT={feed:'support',tenant:'demo',snapshot_id:'support-a-snap',batch_id:'support-a-batch',
  captured_at:iso(T0),time_origin:ORIGIN,expected_count:4,content_sha256:'5'.repeat(64)};
const PIN_A={tenant:'demo',linkDigest:'a'.repeat(64),time_origin:ORIGIN,captured_at:iso(T0),
  orders:{feed:'orders',tenant:'demo',snapshot_id:'orders-a-snap',batch_id:'orders-a-batch',
    captured_at:iso(T0),time_origin:ORIGIN,expected_count:9,content_sha256:'1'.repeat(64),
    expected_total_cents:605335},
  support:SUPPORT};
const PIN_B={tenant:'demo',linkDigest:'b'.repeat(64),time_origin:ORIGIN,captured_at:iso(T1),
  orders:{feed:'orders',tenant:'demo',snapshot_id:'orders-b-snap',batch_id:'orders-b-batch',
    captured_at:iso(T1),time_origin:ORIGIN,expected_count:9,content_sha256:'2'.repeat(64),
    expected_total_cents:605335},
  support:SUPPORT};
const A={rows:ROWS_A,pin:PIN_A,asOf:T0+5000,validUntil:T0+300000};
const B={rows:ROWS_B,pin:PIN_B,asOf:T1+5000,validUntil:T1+300000};
const fresh=x=>structuredClone(x);

// Independent lineage oracle.
const V1=sha({pin:PIN_A,rows:ROWS_A,validUntil:A.validUntil});
const V2=sha({pin:PIN_B,rows:ROWS_B,validUntil:B.validUntil});
const TRACE_A={C7:['K1','K5','K6','K9'],C8:['K2'],C1:['K4'],C9:['K3','K7','K8']};
const TRACE_B={C7:['K1','K3','K5','K6','K9'],C8:['K2'],C1:['K4'],C9:['K7','K8']};
const groupDigest=(rows,customer)=>sha(rows.filter(x=>x.customer===customer));

function workspace(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-s06-lineage-'));
  const file=path.join(dir,'versions.sqlite');
  const env={file,store:new SnapshotStore(file),
    reopen(){env.store.close();env.store=new SnapshotStore(file);return env.store;}};
  t.after(()=>{try{env.store.close();}catch{} fs.rmSync(dir,{recursive:true,force:true});});
  return env;
}
function side(file,fn) {
  const db=new DatabaseSync(file);
  try {return fn(db);} finally {db.close();}
}
// Every user row of every table, in a stable order, plus non-trigger schema.
function dump(file) {
  return side(file,db=>({
    schema:db.prepare(`SELECT type,name,sql FROM sqlite_master WHERE type<>'trigger' ORDER BY type,name`).all(),
    ...Object.fromEntries(TABLES.map(n=>[n,db.prepare(`SELECT * FROM ${n} ORDER BY 1,2,rowid`).all().map(x=>({...x}))]))}));
}
function healthy(file) {
  side(file,db=>{
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(x=>x.integrity_check),['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.equal(db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='trigger'`).get().n,0,
      'no injected trigger may survive');
  });
}
// Check one version against the oracle through the public API and raw SQL.
function lineage(store,file,version,input,traces) {
  assert.deepEqual(store.load('demo',version),{pin:input.pin,asOf:input.asOf,validUntil:input.validUntil,rows:input.rows});
  for(const [customer,ids] of Object.entries(traces)) {
    assert.deepEqual(store.trace('demo',version,customer),input.rows.filter(x=>x.customer===customer),customer);
    assert.deepEqual(store.trace('demo',version,customer).map(x=>x.id),ids,customer);
  }
  assert.deepEqual(store.trace('demo',version,'C404'),[]);
  side(file,db=>{
    const meta=db.prepare('SELECT * FROM snapshots WHERE tenant=? AND version=?').get('demo',version);
    assert.deepEqual(JSON.parse(meta.pin),input.pin,'stored pin');
    assert.equal(meta.observed_ms,input.asOf);
    assert.equal(meta.valid_until_ms,input.validUntil);
    const accounts=db.prepare('SELECT customer,ticket,group_digest FROM snapshot_accounts WHERE version=? ORDER BY customer').all(version);
    assert.deepEqual(accounts.map(a=>({...a})),Object.keys(traces).sort().map(c=>({customer:c,
      ticket:Number(input.rows.find(x=>x.customer===c).ticket),group_digest:groupDigest(input.rows,c)})));
    const positions=db.prepare('SELECT id,position FROM snapshot_orders WHERE version=? ORDER BY position').all(version);
    assert.deepEqual(positions.map(p=>[p.id,p.position]),input.rows.map((x,i)=>[x.id,i]));
  });
}
function oldHeadIntact(env,baseline) {
  assert.equal(env.store.current('demo'),V1,'trusted head stays on V1');
  assert.deepEqual(dump(env.file),baseline,'no leaked or altered record in any table');
  side(env.file,db=>{
    for(const n of TABLES.slice(0,4))
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${n} WHERE version=?`).get(V2).n,0,`${n} has no V2 row`);
  });
  lineage(env.store,env.file,V1,A,TRACE_A);
  assert.throws(()=>env.store.load('demo',V2),/Unknown snapshot/);
  assert.throws(()=>env.store.trace('demo',V2,'C7'),/Unknown snapshot/);
}

test('oracle self-check: only K3 moves, the control total holds and both versions differ',()=>{
  assert.deepEqual(ROWS_B.filter((x,i)=>x.customer!==ROWS_A[i].customer).map(x=>[x.id,ROWS_A.find(y=>y.id===x.id).customer,x.customer]),
    [['K3','C9','C7']]);
  for(const [pin,rows] of [[PIN_A,ROWS_A],[PIN_B,ROWS_B]])
    assert.equal(rows.reduce((s,x)=>s+x.amount,0),pin.orders.expected_total_cents);
  assert.match(V1,/^[0-9a-f]{64}$/);
  assert.notEqual(V1,V2);
  assert.notEqual(groupDigest(ROWS_A,'C7'),groupDigest(ROWS_B,'C7'));
  assert.equal(groupDigest(ROWS_A,'C8'),groupDigest(ROWS_B,'C8'),'untouched groups keep their digest');
  for(const [rows,trace] of [[ROWS_A,TRACE_A],[ROWS_B,TRACE_B]])
    assert.deepEqual(Object.values(trace).flat().sort(),rows.map(x=>x.id).sort());
});

// Late points: the last order row (after the pin, every account and eight
// orders are written) and the head move itself (the final write before COMMIT).
const FAULTS=[
  {name:'last order row K9',sql:`CREATE TRIGGER inject_late BEFORE INSERT ON snapshot_orders
     WHEN NEW.id='K9' AND NEW.version<>'${V1}' BEGIN SELECT RAISE(ABORT,'injected late order failure'); END`,
   error:/injected late order failure/},
  {name:'head pointer move',sql:`CREATE TRIGGER inject_late BEFORE UPDATE ON snapshot_heads
     BEGIN SELECT RAISE(ABORT,'injected late head failure'); END`,
   error:/injected late head failure/},
  // SQLite has already rolled back. The original trigger error must survive.
  {name:'head pointer move with SQLite auto-rollback',sql:`CREATE TRIGGER inject_late BEFORE UPDATE ON snapshot_heads
     BEGIN SELECT RAISE(ROLLBACK,'injected late rollback failure'); END`,
   error:/injected late rollback failure/}];

for(const fault of FAULTS) test(`late SQLite failure at ${fault.name} rolls back V2, keeps V1 lineage through reopen, then a healthy retry publishes the oracle V2`,t=>{
  const env=workspace(t);
  assert.equal(env.store.publish(fresh(A)),V1,'independent V1 id');
  const baseline=dump(env.file);
  lineage(env.store,env.file,V1,A,TRACE_A);

  side(env.file,db=>db.exec(fault.sql));
  assert.throws(()=>env.store.publish(fresh(B)),fault.error);
  oldHeadIntact(env,baseline);
  // The same connection is still usable and still refuses while the fault holds.
  assert.throws(()=>env.store.publish(fresh(B)),fault.error);
  oldHeadIntact(env,baseline);

  // Clear the fault from outside, then reopen as a new process would.
  side(env.file,db=>db.exec('DROP TRIGGER inject_late'));
  env.reopen();
  oldHeadIntact(env,baseline);
  healthy(env.file);

  assert.equal(env.store.publish(fresh(B)),V2,'independent V2 id');
  assert.equal(env.store.current('demo'),V2);
  lineage(env.store,env.file,V2,B,TRACE_B);
  lineage(env.store,env.file,V1,A,TRACE_A);
  const after=dump(env.file);
  assert.deepEqual(after.snapshot_heads,[{tenant:'demo',version:V2}]);
  assert.deepEqual(TABLES.map(n=>after[n].length),[2,8,18,1,0]);
  assert.deepEqual(after.sync_rejections,[],'rollback is not counted as a rejection');

  // Replay and reopen add nothing and keep the full lineage.
  assert.equal(env.store.publish(fresh(B)),V2);
  env.reopen();
  assert.deepEqual(dump(env.file),after);
  assert.equal(env.store.current('demo'),V2);
  lineage(env.store,env.file,V2,B,TRACE_B);
  lineage(env.store,env.file,V1,A,TRACE_A);
  healthy(env.file);
  // A rolled-back attempt must not have consumed V2's watermark: V1 cannot return.
  assert.throws(()=>env.store.publish(fresh(A)),/Stale snapshot rollback/);
});

test('oracle discriminates: a committed but unpublished V2 is reported as a leak',t=>{
  const env=workspace(t);
  env.store.publish(fresh(A));
  const baseline=dump(env.file);
  // Simulate a non-atomic writer: V2 rows land without the head moving.
  side(env.file,db=>{
    db.exec('PRAGMA foreign_keys=ON');
    db.prepare('INSERT INTO snapshots VALUES(?,?,?,?,?)').run('demo',V2,JSON.stringify(PIN_B),B.asOf,B.validUntil);
  });
  assert.equal(env.store.current('demo'),V1);
  assert.throws(()=>oldHeadIntact(env,baseline),/no leaked or altered record/);
});
