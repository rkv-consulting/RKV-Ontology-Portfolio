'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {SnapshotStore}=require('../lab/store.cjs');

function workspace(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-snapshots-'));
  const file=path.join(dir,'versions.sqlite');
  const store=new SnapshotStore(file);
  t.after(()=>{store.close(); fs.rmSync(dir,{recursive:true,force:true});});
  return {file,store};
}
function pair(offset=0) {
  const asOf=Date.parse('2026-12-17T09:00:00.000Z')+offset;
  const captured_at=new Date(asOf).toISOString();
  const pin={captured_at,time_origin:'2026-12-17T00:00:00.000Z',
    orders:{captured_at,snapshot_id:'orders-'+offset},support:{captured_at,snapshot_id:'support-'+offset}};
  const row={tenant:'demo',customer:'C7',resource:'R1',planned:10,due:12,amount:12345,state:'open',ticket:false};
  return {rows:[{...row,id:'K12'},{...row,id:'K9',customer:'C9',ticket:true},
    {...row,id:'K1',amount:250,resource:'R2'}],pin,asOf,validUntil:asOf+3600000};
}

test('publish once, query in source order and retain history after restart',t=>{
  const {file,store}=workspace(t);
  assert.equal(store.current('demo'),null);
  const src=pair();
  const writer=new SnapshotStore(file);
  const v=writer.publish(src);
  writer.close();
  assert.equal(store.current('demo'),v);
  assert.equal(store.publish({...src,asOf:src.asOf+60}),v);
  const newer=store.publish(pair(120));
  assert.notEqual(newer,v);
  assert.deepEqual(store.load('demo',v),src);
  assert.deepEqual(store.trace('demo',v,'C7'),[src.rows[0],src.rows[2]]);
  assert.deepEqual(store.trace('demo',v,'C3'),[]);
});

test('tenant scoping applies to every row, head and lookup',t=>{
  const {store}=workspace(t);
  const v=store.publish(pair());
  const second=pair();
  second.pin.tenant='other';
  assert.throws(()=>store.publish(second),/tenant mismatch/);
  assert.equal(store.current('other'),null);
  second.rows.forEach(row=>{row.tenant='other';});
  const alternate=store.publish(second);
  assert.notEqual(v,alternate);
  assert.deepEqual(store.load('other',alternate),second);
  assert.throws(()=>store.trace('other',v,'C9'),/Unknown snapshot/);
  assert.throws(()=>store.load('demo',alternate),/Unknown snapshot/);
  assert.equal(store.current('demo'),v);
});

test('stale feeds and conflicting snapshots cannot replace the latest version',t=>{
  const {store}=workspace(t);
  store.publish(pair());
  const latest=store.publish(pair(500));
  assert.throws(()=>store.publish(pair()),/Stale/);
  const skew=pair(600);
  skew.pin.support.captured_at=pair(400).pin.captured_at;
  assert.throws(()=>store.publish(skew),/Stale/);
  const conflict=pair(500);
  conflict.rows[0].amount++;
  assert.throws(()=>store.publish(conflict),/Conflicting snapshot/);
  assert.throws(()=>store.publish({...pair(500),validUntil:conflict.validUntil+1}),/Conflicting snapshot/);
  assert.throws(()=>store.publish({...pair(700),asOf:0}),/time window/);
  assert.equal(store.current('demo'),latest);
});

test('a partial insert and a failed readback roll back both records and pointer',t=>{
  const {store,file}=workspace(t);
  const v=store.publish(pair());
  const next=pair(50);
  next.rows[2].id=next.rows[0].id;
  assert.throws(()=>store.publish(next),/UNIQUE/);
  const db=new DatabaseSync(file);
  try {
    db.exec(`CREATE TRIGGER change_last AFTER INSERT ON snapshot_orders WHEN new.position=2
      BEGIN UPDATE snapshot_orders SET amount=0 WHERE version=new.version; END`);
    assert.throws(()=>store.publish(pair(60)),/integrity/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM snapshots').get().n,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM snapshot_orders').get().n,3);
    assert.equal(store.current('demo'),v);
    assert.deepEqual(store.load('demo',v),pair());
  } finally {db.close();}
});

test('corrupt local amounts stop full loads, indexed trace and replay',t=>{
  const {store,file}=workspace(t);
  const v=store.publish(pair());
  const db=new DatabaseSync(file);
  try {db.exec("UPDATE snapshot_orders SET amount=999 WHERE id='K12'");}
  finally {db.close();}
  assert.throws(()=>store.load('demo',v),/integrity/);
  assert.throws(()=>store.trace('demo',v,'C7'),/integrity/);
  assert.throws(()=>store.publish(pair()),/integrity/);
});
