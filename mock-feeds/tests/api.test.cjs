'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {start, get, walk, toEngineRows, decide} = require('./helpers.cjs');

const ORDER_IDS = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9'];
const ACCOUNT_IDS = ['C8', 'C1', 'C9', 'C7'];

test('two feeds run independently on different ports and publish their manifests', async t => {
  const [orders, support] = await Promise.all([start(t, 'orders'), start(t, 'support')]);
  assert.notEqual(orders, support);
  // Per-record fingerprints are checked separately so the rest can be pinned exactly.
  const manifest = async url => {
    const {expected_checksums: sums, ...rest} = (await get(url + '/manifest')).body;
    assert.deepEqual(Object.keys(sums), rest.expected_ids);
    assert.ok(Object.values(sums).every(v => /^[0-9a-f]{64}$/.test(v)) && new Set(Object.values(sums)).size === rest.expected_count);
    return rest;
  };
  assert.deepEqual(await manifest(orders), {
    feed: 'orders', tenant: 'demo',
    snapshot_id: 'orders-incident-snap-0001', batch_id: 'orders-incident-batch-0001',
    captured_at: '2026-12-18T12:00:00.000Z', time_origin: '2026-12-17T00:00:00.000Z',
    expected_count: 9, expected_ids: ORDER_IDS, expected_total_cents: 605335,
    content_sha256: '2873a41c0940b058ea854e2cf6b781c47b50f727e12821f71927f2174695c7af'
  });
  assert.deepEqual(await manifest(support), {
    feed: 'support', tenant: 'demo',
    snapshot_id: 'support-incident-snap-0001', batch_id: 'support-incident-batch-0001',
    captured_at: '2026-12-18T12:00:00.000Z', time_origin: '2026-12-17T00:00:00.000Z',
    expected_count: 4, expected_ids: ACCOUNT_IDS,
    content_sha256: 'add1529bf57d039ed597f13de04d35def9022a7d57f1f516bd306ec43f897954'
  });
  // Each system only knows its own collection.
  assert.equal((await get(orders + '/accounts')).status, 404);
  assert.equal((await get(support + '/commitments')).status, 404);
  assert.deepEqual((await get(orders + '/health')).body, {status: 'ok', feed: 'orders'});
});

test('pages hold two records by default and every page carries the agreed envelope', async t => {
  const orders = await start(t, 'orders'), support = await start(t, 'support');
  const read = await walk(orders, 'orders');
  assert.equal(read.finished, true);
  assert.deepEqual(read.pages.map(p => p.items.length), [2, 2, 2, 2, 1]);
  assert.deepEqual(read.items.map(i => i.order_id), ORDER_IDS);
  for (const page of read.pages) {
    assert.deepEqual(Object.keys(page), ['feed', 'snapshot_id', 'batch_id', 'items', 'next_cursor']);
    assert.equal(page.feed, 'orders');
    assert.equal(page.snapshot_id, 'orders-incident-snap-0001');
    assert.equal(page.batch_id, 'orders-incident-batch-0001');
  }
  const cursors = read.pages.map(p => p.next_cursor);
  assert.equal(cursors.at(-1), null);
  assert.equal(new Set(cursors).size, 5, 'every cursor is different');

  const accounts = await walk(support, 'support');
  assert.deepEqual(accounts.pages.map(p => p.items.length), [2, 2]);
  assert.deepEqual(accounts.items.map(i => i.customer_id), ACCOUNT_IDS);
});

test('records keep source IDs, integer cents, statuses, organization and timestamps', async t => {
  const orders = await start(t, 'orders'), support = await start(t, 'support');
  const k5 = (await walk(orders, 'orders')).items.find(i => i.order_id === 'K5');
  assert.deepEqual(k5, {
    order_id: 'K5', customer_id: 'C7', resource_id: 'R1',
    planned_completion_at: '2026-12-17T10:00:00.000Z',
    promised_deadline_at: '2026-12-17T13:00:00.000Z',
    amount_cents: 20989, currency: 'USD', status: 'open',
    updated_at: '2026-12-18T10:45:00.000Z'
  });
  const c8 = (await walk(support, 'support')).items.find(i => i.customer_id === 'C8');
  assert.deepEqual(c8, {
    customer_id: 'C8', organization_id: 'demo', ticket_status: 'open',
    updated_at: '2026-12-18T11:45:00.000Z'
  });
});

test('limit changes the page size and a cursor resumes exactly where the last page stopped', async t => {
  const orders = await start(t, 'orders');
  const fours = await walk(orders, 'orders', {limit: 4});
  assert.deepEqual(fours.pages.map(p => p.items.length), [4, 4, 1]);
  assert.deepEqual(fours.items.map(i => i.order_id), ORDER_IDS);
  const all = await walk(orders, 'orders', {limit: 100});
  assert.equal(all.pages.length, 1);
  assert.equal(all.pages[0].next_cursor, null);

  // Asking twice with the same cursor gives the same page. Reads change nothing.
  const first = (await get(orders + '/commitments')).body;
  const again = url => get(url).then(r => r.body);
  const url = orders + '/commitments?cursor=' + first.next_cursor;
  assert.deepEqual(await again(url), await again(url));

  const custom = await start(t, 'orders', {pageSize: 3});
  assert.deepEqual((await walk(custom, 'orders')).pages.map(p => p.items.length), [3, 3, 3]);
});

test('incorrect requests get a clear error and never a partial page', async t => {
  const orders = await start(t, 'orders'), support = await start(t, 'support');
  const supportCursor = (await get(support + '/accounts')).body.next_cursor;
  // Take a real cursor and edit the position inside it. The signature no longer matches.
  const real = (await get(orders + '/commitments')).body.next_cursor;
  const edit = offset => Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(real, 'base64url')), offset})).toString('base64url');
  const pastEnd = edit(9), negative = edit(-2), skipAhead = edit(6);
  for (const [path, status, code] of [
    ['/commitments?cursor=not-a-cursor', 400, 'invalid_cursor'],
    ['/commitments?cursor=', 400, 'invalid_cursor'],
    ['/commitments?cursor=' + supportCursor, 400, 'invalid_cursor'], // issued by the other system
    ['/commitments?cursor=' + pastEnd, 400, 'invalid_cursor'],
    ['/commitments?cursor=' + negative, 400, 'invalid_cursor'],
    ['/commitments?cursor=' + skipAhead, 400, 'invalid_cursor'],
    ['/commitments?limit=0', 400, 'invalid_limit'],
    ['/commitments?limit=101', 400, 'invalid_limit'],
    ['/commitments?limit=two', 400, 'invalid_limit'],
    ['/commitments?limit=-1', 400, 'invalid_limit'],
    ['/commitments?limit=1.5', 400, 'invalid_limit'],
    ['/commitments?limit=2&limit=3', 400, 'invalid_query'],
    ['/commitments?page=2', 400, 'invalid_query'],
    ['/manifest?scenario=none', 400, 'invalid_query'],
    ['/orders', 404, 'not_found'],
    ['/', 404, 'not_found']
  ]) {
    const {status: got, body} = await get(orders + path);
    assert.equal(got, status, path);
    assert.equal(body.error.code, code, path);
    assert.equal(typeof body.error.message, 'string');
    assert.equal(body.items, undefined);
  }
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const {status, headers, body} = await get(orders + '/commitments', {method});
    assert.equal(status, 405);
    assert.equal(headers.get('allow'), 'GET');
    assert.equal(body.error.code, 'method_not_allowed');
  }
});

test('invalid server settings are refused before a server starts', () => {
  const {create} = require('../orders/server.cjs');
  assert.throws(() => create({scenario: 'nope'}), /Unknown scenario "nope".*missing_record/);
  assert.throws(() => create({pageSize: 0}), /page-size/);
  assert.throws(() => create({pageSize: 101}), /page-size/);
  assert.throws(() => create({failTimes: -1}), /fail-times/);
  assert.throws(() => create({dataset: 'live'}), /Unknown dataset/);
  assert.throws(() => create({capturedAt: 'yesterday'}), /captured-at/);
});

test('complete data read over HTTP still gives five late orders, four customers and two tasks', async t => {
  const orders = await start(t, 'orders'), support = await start(t, 'support');
  const manifest = (await get(orders + '/manifest')).body;
  const commitments = (await walk(orders, 'orders')).items;
  const accounts = (await walk(support, 'support')).items;
  assert.deepEqual(decide(toEngineRows(manifest, commitments, accounts)), {
    lateOrders: 5,
    customers: ['C8', 'C9', 'C7', 'C1'],
    exposedCents: 209325,
    tasks: ['C9', 'C7']
  });
});

test('a cursor from a different snapshot is refused with 409', async t => {
  const current = await start(t, 'orders');
  const older = await start(t, 'orders', {scenario: 'stale'}); // serves snapshot 0000
  const oldCursor = (await get(older + '/commitments')).body.next_cursor;
  const {status, body} = await get(current + '/commitments?cursor=' + oldCursor);
  assert.equal(status, 409);
  assert.equal(body.error.code, 'snapshot_mismatch');
  const other = await start(t, 'orders', {dataset: 'synthetic'});
  assert.equal((await get(other + '/commitments?cursor=' + (await get(current + '/commitments')).body.next_cursor)).status, 409);
});

test('an optional access token protects data but not the health check', async t => {
  const url = await start(t, 'orders', {token: 'local-test-token'}); // fictional value for the mock only
  for (const path of ['/manifest', '/commitments']) {
    const response = await fetch(url + path);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
    assert.equal((await response.json()).error.code, 'unauthorized');
    assert.equal((await fetch(url + path, {headers: {authorization: 'Bearer wrong-token'}})).status, 401);
    assert.equal((await fetch(url + path, {headers: {authorization: 'Bearer local-test-token'}})).status, 200);
  }
  assert.equal((await get(url + '/health')).status, 200);
  const {create} = require('../orders/server.cjs');
  assert.throws(() => create({token: 'short'}), /token must be/);
});

test('captured-at "now" produces a snapshot that is fresh against the real clock', async t => {
  const before = Date.now();
  const manifest = (await get(await start(t, 'support', {capturedAt: 'now'}) + '/manifest')).body;
  const captured = Date.parse(manifest.captured_at);
  assert.ok(captured >= before - 1000 && captured <= Date.now() + 1000);
});
