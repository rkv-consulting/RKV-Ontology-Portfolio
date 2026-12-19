'use strict';
// One test per failure. Each asserts the symptom a consumer would actually see.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {scenarios} = require('../shared/scenarios.cjs');
const {start, get, walk, toEngineRows, decide, PATHS} = require('./helpers.cjs');

const ids = (items, key) => items.map(i => i[key]);
const orderIds = items => ids(items, 'order_id');
const accountIds = items => ids(items, 'customer_id');
const applies = (name, feed) => !scenarios[name].feeds || scenarios[name].feeds.includes(feed);

// Read both healthy feeds once, then swap in the scenario under test.
async function engineResult(t, feed, scenario) {
  const orders = await start(t, 'orders', feed === 'orders' ? {scenario} : {});
  const support = await start(t, 'support', feed === 'support' ? {scenario} : {});
  const manifest = (await get(orders + '/manifest')).body;
  return decide(toEngineRows(manifest, (await walk(orders, 'orders')).items, (await walk(support, 'support')).items));
}

test('the manifest is identical under every scenario', async t => {
  for (const feed of ['orders', 'support']) {
    const clean = (await get(await start(t, feed) + '/manifest')).body;
    for (const name of Object.keys(scenarios)) {
      if (!applies(name, feed)) continue;
      const url = await start(t, feed, {scenario: name});
      assert.deepEqual((await get(url + '/manifest')).body, clean, feed + ' ' + name);
    }
  }
});

test('missing_record: order K5 never arrives and the count is one short', async t => {
  const {items, finished} = await walk(await start(t, 'orders', {scenario: 'missing_record'}), 'orders');
  assert.equal(finished, true);
  assert.deepEqual(orderIds(items), ['K1', 'K2', 'K3', 'K4', 'K6', 'K7', 'K8', 'K9']);
  const accounts = await walk(await start(t, 'support', {scenario: 'missing_record'}), 'support');
  assert.deepEqual(accountIds(accounts.items), ['C8', 'C1', 'C7']);
});

test('substituted_record: K99 replaces K5 while the total stays at nine', async t => {
  const {items} = await walk(await start(t, 'orders', {scenario: 'substituted_record'}), 'orders');
  assert.equal(items.length, 9);
  assert.deepEqual(orderIds(items), ['K1', 'K2', 'K3', 'K4', 'K99', 'K6', 'K7', 'K8', 'K9']);
  // Everything except the ID is unchanged, so a count or a total would not notice.
  assert.equal(items[4].amount_cents, 20989);
  assert.equal(items[4].customer_id, 'C7');
  const accounts = await walk(await start(t, 'support', {scenario: 'substituted_record'}), 'support');
  assert.deepEqual(accountIds(accounts.items), ['C8', 'C99', 'C9', 'C7']);
});

test('missing_final_page: pagination ends cleanly but the last page is never offered', async t => {
  const read = await walk(await start(t, 'orders', {scenario: 'missing_final_page'}), 'orders');
  assert.equal(read.finished, true);
  assert.equal(read.pages.length, 4);
  assert.equal(read.pages.at(-1).next_cursor, null);
  assert.deepEqual(orderIds(read.items), ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8']);
  const accounts = await walk(await start(t, 'support', {scenario: 'missing_final_page'}), 'support');
  assert.deepEqual(accountIds(accounts.items), ['C8', 'C1']);
});

test('duplicate_record: K4 ends one page and starts the next', async t => {
  const read = await walk(await start(t, 'orders', {scenario: 'duplicate_record'}), 'orders');
  assert.equal(read.items.length, 10);
  assert.deepEqual(read.pages[1].items.at(-1), read.pages[2].items[0]);
  assert.equal(read.pages[2].items[0].order_id, 'K4');
  assert.equal(new Set(orderIds(read.items)).size, 9);
  // The existing engine refuses the repeated ID rather than counting it twice.
  await assert.rejects(engineResult(t, 'orders', 'duplicate_record'), /Duplicate billable item ID/);
  const accounts = await walk(await start(t, 'support', {scenario: 'duplicate_record'}), 'support');
  assert.deepEqual(accountIds(accounts.items), ['C8', 'C1', 'C1', 'C9', 'C7']);
});

test('unknown_customer: K5 points to a customer the support system has never heard of', async t => {
  const {items} = await walk(await start(t, 'orders', {scenario: 'unknown_customer'}), 'orders');
  assert.deepEqual(orderIds(items), ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9']);
  assert.equal(items[4].customer_id, 'C404');
  const known = accountIds((await walk(await start(t, 'support'), 'support')).items);
  assert.equal(known.includes('C404'), false);
  const accounts = await walk(await start(t, 'support', {scenario: 'unknown_customer'}), 'support');
  assert.deepEqual(accountIds(accounts.items), ['C8', 'C1', 'C9', 'C77']);
});

test('misassigned_customer: every ID check passes yet the decision is wrong', async t => {
  const url = await start(t, 'orders', {scenario: 'misassigned_customer'});
  const {items} = await walk(url, 'orders');
  assert.deepEqual(orderIds(items), (await get(url + '/manifest')).body.expected_ids);
  assert.equal(items[2].order_id, 'K3');
  assert.equal(items[2].customer_id, 'C7'); // truly C9
  const result = await engineResult(t, 'orders', 'misassigned_customer');
  assert.equal(result.lateOrders, 5);
  assert.deepEqual(result.customers, ['C8', 'C7', 'C1']); // C9 has vanished
  assert.deepEqual(result.tasks, ['C7']);
});

test('wrong_organization: one account is tagged with another organization', async t => {
  const url = await start(t, 'support', {scenario: 'wrong_organization'});
  const {items} = await walk(url, 'support');
  const tenant = (await get(url + '/manifest')).body.tenant;
  assert.deepEqual(items.filter(i => i.organization_id !== tenant).map(i => [i.customer_id, i.organization_id]),
    [['C7', 'other-org']]);
  const orders = require('../orders/server.cjs');
  assert.throws(() => orders.create({scenario: 'wrong_organization'}), /only applies to the support feed/);
});

test('stale: every page is from an older snapshot with out-of-date values', async t => {
  const url = await start(t, 'orders', {scenario: 'stale'});
  const manifest = (await get(url + '/manifest')).body;
  const read = await walk(url, 'orders');
  for (const page of read.pages) {
    assert.equal(page.snapshot_id, 'orders-incident-snap-0000');
    assert.notEqual(page.snapshot_id, manifest.snapshot_id);
  }
  assert.equal(read.items.find(i => i.order_id === 'K8').status, 'open'); // cancelled in the current snapshot
  const dayBefore = Date.parse(manifest.captured_at) - 24 * 3600000;
  assert.ok(read.items.every(i => Date.parse(i.updated_at) < dayBefore));

  const support = await walk(await start(t, 'support', {scenario: 'stale'}), 'support');
  assert.equal(support.items.find(i => i.customer_id === 'C8').ticket_status, 'none');
  // Trusting the stale ticket status would propose a third, unnecessary task.
  assert.deepEqual((await engineResult(t, 'support', 'stale')).tasks, ['C8', 'C9', 'C7']);
});

test('snapshot_change: the snapshot ID switches after the first page', async t => {
  const read = await walk(await start(t, 'orders', {scenario: 'snapshot_change'}), 'orders');
  assert.deepEqual(read.pages.map(p => p.snapshot_id.slice(-4)), ['0001', '0002', '0002', '0002', '0002']);
  assert.deepEqual(read.pages.map(p => p.batch_id.slice(-4)), ['0001', '0002', '0002', '0002', '0002']);
  const k6 = read.items.find(i => i.order_id === 'K6');
  assert.equal(k6.promised_deadline_at, '2026-12-18T09:00:00.000Z'); // one hour earlier than snapshot 0001
  assert.equal(k6.updated_at, '2026-12-18T13:00:00.000Z'); // changed after the manifest was captured
  // Mixing the two snapshots silently adds a sixth late order.
  assert.equal((await engineResult(t, 'orders', 'snapshot_change')).lateOrders, 6);

  const support = await walk(await start(t, 'support', {scenario: 'snapshot_change'}), 'support');
  assert.deepEqual(support.pages.map(p => p.snapshot_id.slice(-4)), ['0001', '0002']);
  assert.equal(support.items.find(i => i.customer_id === 'C9').ticket_status, 'open');
});

test('repeated_cursor: page two hands back the cursor that fetched it', async t => {
  const url = await start(t, 'orders', {scenario: 'repeated_cursor'});
  const first = (await get(url + '/commitments')).body;
  const second = (await get(url + '/commitments?cursor=' + first.next_cursor)).body;
  assert.equal(second.next_cursor, first.next_cursor);
  assert.deepEqual(orderIds(second.items), ['K3', 'K4']);
  // A reader with no loop detection never finishes. Ours stops at its page limit.
  const read = await walk(url, 'orders', {maxPages: 8});
  assert.equal(read.finished, false);
  assert.equal(read.pages.length, 8);
});

test('timeout: page two hangs once, then the same cursor succeeds', async t => {
  const url = await start(t, 'orders', {scenario: 'timeout'});
  const first = (await get(url + '/commitments')).body;
  const pageTwo = url + '/commitments?cursor=' + first.next_cursor;
  await assert.rejects(get(pageTwo, {timeoutMs: 150}), {name: 'TimeoutError'});
  const retry = await get(pageTwo, {timeoutMs: 1000});
  assert.equal(retry.status, 200);
  assert.deepEqual(orderIds(retry.body.items), ['K3', 'K4']);
});

test('timeout with fail-times always never recovers, and the server still shuts down', async t => {
  const url = await start(t, 'support', {scenario: 'timeout', failTimes: Infinity});
  const first = (await get(url + '/accounts')).body;
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(get(url + '/accounts?cursor=' + first.next_cursor, {timeoutMs: 100}), {name: 'TimeoutError'});
  }
  assert.equal((await get(url + '/manifest')).status, 200); // other requests are unaffected
});

test('temporary_failure: two 503 responses with Retry-After, then success', async t => {
  const url = await start(t, 'orders', {scenario: 'temporary_failure'});
  const first = (await get(url + '/commitments')).body;
  const pageTwo = url + '/commitments?cursor=' + first.next_cursor;
  for (let attempt = 0; attempt < 2; attempt++) {
    const {status, headers, body} = await get(pageTwo);
    assert.equal(status, 503);
    assert.equal(headers.get('retry-after'), '1');
    assert.equal(body.error.code, 'temporarily_unavailable');
    assert.equal(body.items, undefined);
  }
  const recovered = await get(pageTwo);
  assert.equal(recovered.status, 200);
  assert.deepEqual(orderIds(recovered.body.items), ['K3', 'K4']);

  const never = await start(t, 'orders', {scenario: 'temporary_failure', failTimes: 0});
  assert.equal((await walk(never, 'orders')).items.length, 9);
});

test('rate_limited: two 429 responses with Retry-After, then success', async t => {
  const url = await start(t, 'support', {scenario: 'rate_limited'});
  const pageTwo = url + '/accounts?cursor=' + (await get(url + '/accounts')).body.next_cursor;
  for (let attempt = 0; attempt < 2; attempt++) {
    const {status, headers, body} = await get(pageTwo);
    assert.deepEqual([status, headers.get('retry-after'), body.error.code], [429, '1', 'rate_limited']);
  }
  assert.deepEqual(accountIds((await get(pageTwo)).body.items), ['C9', 'C7']);
});

test('scenarios combine with commas, with at most one transport fault', async t => {
  const url = await start(t, 'orders', {scenario: 'missing_record,duplicate_record,repeated_cursor'});
  const first = (await get(url + '/commitments')).body;
  const second = (await get(url + '/commitments?cursor=' + first.next_cursor)).body;
  assert.equal(second.next_cursor, first.next_cursor);
  const plain = await walk(await start(t, 'orders', {scenario: 'missing_record,duplicate_record'}), 'orders');
  assert.deepEqual(orderIds(plain.items), ['K1', 'K2', 'K3', 'K4', 'K4', 'K6', 'K7', 'K8', 'K9']);
  const orders = require('../orders/server.cjs');
  assert.throws(() => orders.create({scenario: 'timeout,rate_limited'}), /at most one of timeout/);
  assert.throws(() => orders.create({scenario: 'stale,stale'}), /listed twice/);
  assert.throws(() => orders.create({scenario: 'stale,'}), /Unknown scenario ""/);
  assert.throws(() => orders.create({scenario: 'missing_record,wrong_organization'}), /only applies to the support feed/);
});

test('every scenario is documented and applies to at least one feed', () => {
  for (const [name, scenario] of Object.entries(scenarios)) {
    assert.match(name, /^[a-z_]+$/);
    assert.ok(scenario.summary.length > 10 && scenario.detect.length > 10, name);
    assert.ok(Object.keys(PATHS).some(feed => applies(name, feed)), name);
  }
});
