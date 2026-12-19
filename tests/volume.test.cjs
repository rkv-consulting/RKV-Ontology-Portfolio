'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {manifest,Projection,trial} = require('../lab/volume.cjs');

const change = (id,version,cents) => ({tenant:'demo', id, version, cents});
const start = [change('A',1,100), change('B',1,80)];
function setup(t) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-page-'));
  const file=path.join(tmp,'projection.sqlite');
  const db=new Projection(file);
  t.after(()=>{db.close();fs.rmSync(tmp,{recursive:true,force:true});});
  db.apply(manifest(1,start),start);
  return {db,file};
}

test('an incomplete, substituted or reordered page never advances the source checkpoint',t=>{
  const {db}=setup(t);
  const rows=[change('A',2,150),change('B',2,null)];
  const h=manifest(2,rows);
  for (const bad of [[rows[0]],rows.toReversed(),[rows[0],change('B',2,0)]])
    assert.throws(()=>db.apply(h,bad),/Incomplete or altered/);
  assert.throws(()=>db.apply({...h,count:7},rows),/Incomplete or altered/);
  assert.throws(()=>db.apply({...h,sequence:3},rows),/Incomplete or altered/);
  assert.throws(()=>db.apply(manifest(3,rows),rows),/Missing prior/);
  assert.equal(db.checkpoint(),1);
  assert.equal(db.get('A').cents,100);
  assert.equal(db.get('B').cents,80);
});

test('late conflicting or stale revisions roll back earlier changes on the same page',t=>{
  const {db,file}=setup(t);
  const two=[change('A',2,null)];
  db.apply(manifest(2,two),two);
  const peer=new Projection(file);
  t.after(()=>peer.close());
  for (const invalid of [change('A',1,100),change('A',2,150)]) {
    const rows=[change('B',2,90),invalid];
    assert.throws(()=>db.apply(manifest(3,rows),rows),/Stale or conflicting/);
    assert.equal(peer.checkpoint(),2);
    assert.equal(peer.get('B').cents,80);
    assert.equal(peer.get('A').cents,null);
  }
  const valid=[change('B',2,90),change('A',3,0)];
  assert.deepEqual(peer.apply(manifest(3,valid),valid),{checkpoint:3,changes:2,replay:false});
  assert.equal(db.get('A').cents,0);
});

test('exact page replay after a restart leaves newer rows intact and mismatched replays fail',t=>{
  const {db,file}=setup(t);
  const rows=[change('A',2,105),change('B',2,null)];
  db.apply(manifest(2,rows),rows);
  const reopened=new Projection(file);
  t.after(()=>reopened.close());
  assert.deepEqual(reopened.apply(manifest(1,start),start),{checkpoint:2,changes:0,replay:true});
  assert.deepEqual(reopened.apply(manifest(2,rows),rows),{checkpoint:2,changes:0,replay:true});
  const altered=[change('A',1,99)];
  assert.throws(()=>reopened.apply(manifest(1,altered),altered),/Conflicting page replay/);
  assert.deepEqual(reopened.apply(manifest(3,rows),rows),{checkpoint:3,changes:0,replay:false});
  assert.deepEqual([...reopened.ordered()].map(r=>({...r})),[
    {id:'A',version:2,cents:105},{id:'B',version:2,cents:null}
  ]);
});

test('a fault after item writes but before the checkpoint rolls the whole page back',t=>{
  const {db,file}=setup(t);
  const injector=new DatabaseSync(file);
  try {
    injector.exec(`CREATE TRIGGER fail_commit BEFORE INSERT ON volume_pages BEGIN
        SELECT RAISE(ABORT,'checkpoint unavailable'); END`);
    const rows=[change('B',2,null),change('C',1,210)];
    assert.throws(()=>db.apply(manifest(2,rows),rows),/checkpoint unavailable/);
    assert.equal(db.checkpoint(),1);
    assert.equal(db.get('B').cents,80);
    assert.equal(db.get('C'),undefined);
    injector.exec('DROP TRIGGER fail_commit');
    assert.equal(db.apply(manifest(2,rows),rows).changes,2);
  } finally { injector.close(); }
});

test('invalid identity, unsupported fields, bad money and repeated keys are blocked',t=>{
  const {db}=setup(t);
  const a=change('A',3,100);
  for (const bad of [[],new Array(1),[a,a],[a,change('A',4,90)],Array(5001).fill(a),
    [{...a,tenant:'foreign'}],[{...a,extra:true}],[{...a,id:'A\0'}],
    ...[0,-1,1.1,Number.MAX_SAFE_INTEGER+1].map(version=>[{...a,version}]),
    ...[undefined,false,-1,10000000001,NaN,0.1,'10'].map(cents=>[{...a,cents}])])
    assert.throws(()=>db.apply(manifest(2,[a]),bad),/Invalid|schema/);
  assert.equal(db.checkpoint(),1);
});

test('small file-backed rebuild proves every key, including the uneven final page',()=>{
  const r=trial(250);
  assert.equal(r.verifiedKeys,250);
  assert.equal(r.edits,3);
  assert.equal(r.deleted,2);
  assert.equal(r.activeCents,1144325);
  assert.match(r.plan[0],/PRIMARY KEY/);
});
