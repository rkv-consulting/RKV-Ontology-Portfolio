'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {SandboxDesk} = require('../lab/destination.cjs');
const {startDesk} = require('../lab/desk-client.cjs');
const key = 'demo/hub-001/internal_review/C7';
const payload = {tenant:'demo', incident:'hub-001', customer:'C7', kind:'internal_review',
  owner:'Dispatch lead', orderIds:['K1','K5'], exposureCents:33000};

function file(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'rkv-http-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,'desk.sqlite');
}

test('a receiver dies after committing, a second receiver verifies one persisted ticket',async t=>{
  const filename = file(t);
  const first = await startDesk(filename,{dropAfterCommit:true});
  try {
    assert.notEqual(first.pid,process.pid);
    assert.equal(await first.lookup(key),null);
    await assert.rejects(first.create(key,payload),/fetch failed/);
  } finally { await first.close(); }
  const second = await startDesk(filename);
  try {
    assert.notEqual(second.pid,first.pid);
    const receipt = await second.lookup(key);
    assert.deepEqual(receipt,{key,id:'SD-1',payload});
    assert.deepEqual(await second.create(key,payload),receipt);
    await assert.rejects(second.create(key,{...payload,owner:'someone else'}),/409/);
    assert.deepEqual(await second.lookup(key),receipt);
  } finally { await second.close(); }
  const db = new SandboxDesk(filename);
  try { assert.equal(db.count(),1); } finally { db.close(); }
});

test('desk HTTP requires its per-session token and the supported tenant and action',async t=>{
  const desk = await startDesk(file(t));
  try {
    const endpoint='http://127.0.0.1:'+desk.port+'/tickets';
    const denied=await fetch(endpoint,{method:'POST', body:JSON.stringify({key,payload}),
      headers:{'content-type':'application/json',authorization:'Bearer incorrect'}});
    assert.equal(denied.status,401);
    assert.equal((await fetch(endpoint+'?key='+encodeURIComponent(key))).status,401);
    await assert.rejects(desk.create(key,{...payload,tenant:'other'}),/400/);
    await assert.rejects(desk.create(key,{...payload,kind:'refund'}),/400/);
    await assert.rejects(desk.create(key,{...payload,exposureCents:NaN}),/plain JSON/);
    assert.equal(await desk.lookup(key),null);
  } finally { await desk.close(); }
  await assert.rejects(desk.lookup(key),/unavailable/);
  await desk.close();
});

test('the receiver refuses an unavailable storage path without hanging',async t=>{
  await assert.rejects(startDesk(path.join(file(t),'missing','db')),/before startup/);
});
