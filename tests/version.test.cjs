'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {start, get} = require('../mock-feeds/tests/helpers.cjs');
const {createFeed} = require('../mock-feeds/shared/feed.cjs');
const {loadWorld} = require('../mock-feeds/shared/dataset.cjs');
const {scenarios} = require('../mock-feeds/shared/scenarios.cjs');

for (const feed of ['orders', 'support']) {
  test(feed+' version is the compact manifest for a healthy feed', async t => {
    const base = await start(t, feed, {dataset:'synthetic', count:250});
    const {expected_ids, expected_checksums, ...fields} = (await get(base+'/manifest')).body;
    const {status, headers, body} = await get(base+'/version');
    assert.equal(status, 200);
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.deepEqual(body, {...fields, fast_path:true});
    assert.ok(JSON.stringify(body).length < 512);
  });

  test(feed+' disables fast reuse for every injected fault, including combined failures', () => {
    const world = loadWorld();
    const clean = createFeed({feed, world}).version;
    const faults = Object.keys(scenarios).filter(s => s !== 'none' &&
      (!scenarios[s].feeds || scenarios[s].feeds.includes(feed)));
    for (const scenario of [...faults, 'none,timeout', 'missing_record,temporary_failure']) {
      const {version} = createFeed({feed, world, scenario});
      assert.deepEqual(version, {...clean, fast_path:false}, scenario);
    }
  });
}

test('version enforces authentication, read-only access and empty query', async t => {
  const base = await start(t, 'orders', {token:'example-only'});
  const headers = {authorization:'Bearer example-only'};
  assert.equal((await get(base+'/version')).status, 401);
  assert.equal((await fetch(base+'/version', {headers:{authorization:'Bearer incorrect'}})).status, 401);
  assert.equal((await fetch(base+'/version?limit=1', {headers})).status, 400);
  assert.equal((await fetch(base+'/version', {headers, method:'POST'})).status, 405);
  assert.equal((await fetch(base+'/version', {headers})).status, 200);
});

test('snapshot records and metadata remain fixed across in-process reads', () => {
  const world = loadWorld();
  const source = createFeed({feed:'orders', world});
  const first = source.page().body.items;
  const prior = structuredClone(first);
  world.commitments[0].customer_id = 'changed';
  assert.throws(()=>{ first[0].customer_id='changed'; }, TypeError);
  first.pop();
  assert.deepEqual(source.page().body.items, prior);
  assert.throws(()=>{ source.version.fast_path=false; }, TypeError);
  assert.throws(()=>{ source.manifest.expected_ids.pop(); }, TypeError);
  assert.throws(()=>{ source.manifest.expected_checksums.K1='changed'; }, TypeError);
  assert.throws(()=>{ source.version=null; }, TypeError);
});

test('identical snapshot labels can still describe a different capture', () => {
  const source = capturedAt=>createFeed({feed:'orders', world:loadWorld({capturedAt})}).version;
  const left=source('2026-12-17T09:00:00.000Z'), right=source('2026-12-17T09:01:00.000Z');
  assert.equal(left.snapshot_id, right.snapshot_id);
  assert.notEqual(left.captured_at, right.captured_at);
  assert.notEqual(left.content_sha256, right.content_sha256);
});
