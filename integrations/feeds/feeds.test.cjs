'use strict';
// End to end: real mock servers, the reader, the checks, and the existing
// run.cjs / execute.cjs pipeline on the saved result.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {spawn} = require('node:child_process');
const mock = {orders: require('../../mock-feeds/orders/server.cjs'), support: require('../../mock-feeds/support/server.cjs')};
const {pull, parseCli} = require('./pull.cjs');
const {readFeed} = require('./read.cjs');
const {verifyPair, fingerprint} = require('./verify.cjs');
const {run} = require('../../run.cjs');
const {execute, executeLive} = require('../../execute.cjs');

const root = path.resolve(__dirname, '../..');
const AS_OF = new Date('2026-12-18T13:00:00.000Z'); // one hour after the fixed snapshot
const FAST = {timeoutMs: 300, retries: 3, backoffMs: 5, maxWaitMs: 10};

async function setup(t, {orders = {}, support = {}} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-feeds-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const urls = {}, running = {};
  for (const [name, options] of Object.entries({orders, support})) {
    running[name] = mock[name].create(options);
    urls[name] = (await running[name].listen(0)).url;
  }
  t.after(() => Promise.all(Object.values(running).map(server => server?.close())));
  // Replace one system with a differently behaving one at the SAME address,
  // as if the real system changed between proposal and approval. null stops it.
  const swap = async (name, options) => {
    await running[name]?.close();
    running[name] = options === null ? null : mock[name].create(options);
    if (running[name]) await running[name].listen(Number(new URL(urls[name]).port));
  };
  const outDir = path.join(dir, 'input');
  const go = (extra = {}) => pull({ordersUrl: urls.orders, supportUrl: urls.support, outDir, asOf: AS_OF, ...FAST, ...extra});
  return {dir, urls, outDir, go, swap};
}

test('healthy feeds save the same files as the CSV example and drive the existing approval flow', async t => {
  const {dir, outDir, go} = await setup(t);
  assert.deepEqual(await go(), {outDir, orders: 9, accounts: 4,
    snapshots: {orders: 'orders-incident-snap-0001', support: 'support-incident-snap-0001'}});
  for (const file of ['commitments.csv', 'accounts.csv']) {
    assert.equal(fs.readFileSync(path.join(outDir, file), 'utf8'),
      fs.readFileSync(path.join(root, 'examples/incident', file), 'utf8'), file);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(root, 'examples/incident/manifest.json'), 'utf8')));
  const source = JSON.parse(fs.readFileSync(path.join(outDir, 'source.json'), 'utf8'));
  assert.equal(source.verified_as_of, AS_OF.toISOString());
  assert.equal(source.feeds.orders.records, 9);
  assert.match(source.feeds.support.content_sha256, /^[0-9a-f]{64}$/);

  const proposal = path.join(dir, 'proposal'), db = path.join(dir, 'demo.sqlite');
  const summary = run(outDir, proposal);
  // The proposal's evidence names the exact snapshot of each system it used.
  const evidence = JSON.parse(fs.readFileSync(path.join(proposal, 'evidence.json'), 'utf8'));
  assert.deepEqual(evidence.source.orders, {snapshot_id: 'orders-incident-snap-0001', batch_id: 'orders-incident-batch-0001',
    captured_at: '2026-12-18T12:00:00.000Z', content_sha256: source.feeds.orders.content_sha256});
  assert.equal(evidence.source.support.snapshot_id, 'support-incident-snap-0001');
  assert.deepEqual([summary.hit_rows, summary.customers, summary.selected, summary.exposed_cents], [5, 4, 2, 209325]);
  const live = flag => executeLive(outDir, proposal, db, flag, {asOf: AS_OF, ...FAST});
  await assert.rejects(live(), /Manager review required/);
  assert.equal(fs.existsSync(db), false);
  assert.equal((await live('--approve')).created, 2);
  assert.equal((await live('--approve')).created, 0); // replay makes no duplicates
  // The plain synchronous path cannot be used to skip the live check.
  assert.throws(() => execute(outDir, proposal, db, '--approve'), /pulled from live feeds/);
});

// [scenario, broken feed, problem code, message]
for (const [scenario, feed, code, message] of [
  ['missing_record', 'orders', 'missing_record', /orders incomplete, missing K5/],
  ['missing_record', 'support', 'missing_record', /support incomplete, missing C9/],
  ['substituted_record', 'orders', 'missing_record', /missing K5/],
  ['missing_final_page', 'orders', 'missing_record', /missing K9/],
  ['missing_final_page', 'support', 'missing_record', /missing C9/],
  ['duplicate_record', 'orders', 'duplicate_record', /K4 more than once/],
  ['duplicate_record', 'support', 'duplicate_record', /C1 more than once/],
  ['unknown_customer', 'orders', 'missing_account', /K5 refers to customer C404/],
  ['unknown_customer', 'support', 'missing_record', /missing C7/],
  ['misassigned_customer', 'orders', 'content_mismatch', /orders record K3 does not match the manifest fingerprint/],
  ['wrong_organization', 'support', 'wrong_organization', /C7 belongs to other-org/],
  ['stale', 'orders', 'snapshot_mismatch', /snap-0000/],
  ['stale', 'support', 'snapshot_mismatch', /snap-0000/],
  ['snapshot_change', 'orders', 'snapshot_mismatch', /snap-0002/],
  ['snapshot_change', 'support', 'snapshot_mismatch', /snap-0002/],
  ['repeated_cursor', 'orders', 'repeated_cursor', /already used/],
  ['missing_record,timeout', 'orders', 'missing_record', /missing K5/] // retry succeeds, the gap is still caught
]) {
  test(scenario + ' on ' + feed + ' blocks the pull and leaves no files', async t => {
    const {outDir, go} = await setup(t, {[feed]: {scenario}});
    await assert.rejects(go(), error => {
      assert.equal(error.name, 'FeedProblem');
      assert.equal(error.code, code);
      assert.match(error.message, message);
      return true;
    });
    assert.equal(fs.existsSync(outDir), false);
  });
}

for (const [scenario, code] of [['timeout', 'timeout'], ['temporary_failure', 'unavailable'], ['rate_limited', 'rate_limited']]) {
  test(scenario + ' recovers through retries, but a permanent fault blocks the pull', async t => {
    const brief = await setup(t, {orders: {scenario}, support: {scenario}});
    assert.equal((await brief.go()).orders, 9);
    const permanent = await setup(t, {orders: {scenario, failTimes: Infinity}});
    await assert.rejects(permanent.go({retries: 2, timeoutMs: 100}), {code, message: /after 3 attempts/});
    assert.equal(fs.existsSync(permanent.outDir), false);
  });
}

test('freshness is judged against the reader clock', async t => {
  const {outDir, go} = await setup(t);
  await assert.rejects(go({asOf: new Date('2026-12-20T12:00:00.000Z')}), {code: 'stale', message: /48 hours old, limit is 24/});
  await assert.rejects(go({asOf: new Date('2026-12-18T11:00:00.000Z')}), {code: 'clock_mismatch'});
  assert.equal(fs.existsSync(outDir), false);
  assert.equal((await go({asOf: new Date('2026-12-20T12:00:00.000Z'), maxAgeHours: 72})).orders, 9);
});

test('a required access token is enforced and a wrong one is not retried', async t => {
  const token = 'local-test-token'; // fictional value for the mock only
  const {go, outDir} = await setup(t, {orders: {token}, support: {token}});
  await assert.rejects(go(), {code: 'unauthorized'});
  await assert.rejects(go({token: 'something-else'}), {code: 'unauthorized'});
  assert.equal(fs.existsSync(outDir), false);
  assert.equal((await go({token})).accounts, 4);
});

test('only local mock addresses are accepted, existing folders are never overwritten', async t => {
  const {urls, outDir, go, dir} = await setup(t);
  for (const bad of ['https://example.com', 'http://example.com:4101', 'ftp://127.0.0.1', 'not a url']) {
    await assert.rejects(pull({ordersUrl: bad, supportUrl: urls.support, outDir, asOf: AS_OF}), {code: 'invalid_url'});
  }
  await assert.rejects(pull({ordersUrl: urls.orders, supportUrl: urls.support, outDir: dir, asOf: AS_OF}), /already exists/);
  await go();
  await assert.rejects(go(), /already exists/);
});

test('a feed that is not running is reported as unreachable', async t => {
  const {urls, outDir} = await setup(t);
  const closed = mock.orders.create();
  const {url} = await closed.listen(0);
  await closed.close();
  await assert.rejects(pull({ordersUrl: url, supportUrl: urls.support, outDir, asOf: AS_OF, ...FAST, retries: 1}),
    {code: 'unreachable', message: /after 2 attempts/});
});

// A hand-made server that returns whatever the test tells it to.
async function fake(t, respond) {
  const server = http.createServer((req, res) => {
    const reply = respond(new URL(req.url, 'http://x'));
    res.writeHead(reply.status ?? 200, {'content-type': 'application/json'});
    res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}
const manifest = (extra = {}) => ({feed: 'orders', tenant: 'demo', snapshot_id: 's1', batch_id: 'b1',
  captured_at: '2026-12-18T12:00:00.000Z', time_origin: '2026-12-17T00:00:00.000Z',
  expected_count: 1, expected_ids: ['A'], content_sha256: 'a'.repeat(64), expected_checksums: {A: 'b'.repeat(64)}, ...extra});
const page = (extra = {}) => ({feed: 'orders', snapshot_id: 's1', batch_id: 'b1', items: [{order_id: 'A'}], next_cursor: null, ...extra});

test('malformed answers from a source are refused', async t => {
  for (const [name, m, p, code] of [
    ['not JSON', 'oops', page(), 'invalid_response'],
    ['manifest for another feed', manifest({feed: 'support'}), page(), 'invalid_manifest'],
    ['count contradicts ID list', manifest({expected_count: 2}), page(), 'invalid_manifest'],
    ['repeated manifest ID', manifest({expected_count: 2, expected_ids: ['A', 'A']}), page(), 'invalid_manifest'],
    ['no fingerprint', manifest({content_sha256: undefined}), page(), 'invalid_manifest'],
    ['no per-record fingerprints', manifest({expected_checksums: undefined}), page(), 'invalid_manifest'],
    ['fingerprint for the wrong record', manifest({expected_checksums: {B: 'b'.repeat(64)}}), page(), 'invalid_manifest'],
    ['bad capture time', manifest({captured_at: 'today'}), page(), 'invalid_manifest'],
    ['empty page', manifest(), page({items: []}), 'invalid_page'],
    ['page without cursor field', manifest(), page({next_cursor: undefined}), 'invalid_page'],
    ['page from other batch', manifest(), page({batch_id: 'b2'}), 'snapshot_mismatch'],
    ['record without ID', manifest(), page({items: [{}]}), 'invalid_record'],
    ['more pages than promised', manifest(), page({next_cursor: 'more'}), 'too_many_records'],
    ['server error', manifest(), {status: 500, body: {error: {code: 'internal_error'}}}, 'http_error']
  ]) {
    const url = await fake(t, u => u.pathname === '/manifest' ? {body: m} : (p.status ? p : {body: p}));
    await assert.rejects(readFeed('orders', url, FAST), {code}, name);
  }
});

test('record-level checks catch values the manifest IDs cannot', async t => {
  const {urls} = await setup(t);
  const fresh = async () => [await readFeed('orders', urls.orders, FAST), await readFeed('support', urls.support, FAST)];
  const check = (orders, support) => verifyPair(orders, support, {asOf: AS_OF});
  assert.equal(check(...await fresh()).rows.length, 9);
  for (const [change, code] of [
    [([o]) => { o.items[0].amount_cents += 1; }, 'content_mismatch'],
    [([o]) => { o.items[0].extra_field = 'added'; }, 'content_mismatch'],
    [([o]) => { o.items[3].updated_at = '2026-12-18T12:30:00.000Z'; }, 'content_mismatch'],
    [([o]) => { o.items[0].amount_cents = 120.5; }, 'invalid_record'],
    [([o]) => { o.items[0].currency = 'EUR'; }, 'invalid_record'],
    [([o]) => { o.items[0].status = 'shipped'; }, 'invalid_record'],
    [([o]) => { o.items[0].promised_deadline_at = '2026-12-17T10:30:00.000Z'; }, 'invalid_record'],
    [([o]) => { o.items[0].planned_completion_at = 'soon'; }, 'invalid_record'],
    [([, s]) => { s.items[0].ticket_status = 'maybe'; }, 'invalid_record'],
    [([, s]) => { s.items[0].ticket_status = 'none'; }, 'content_mismatch'],
    [([o]) => { o.manifest.tenant = 'other'; }, 'wrong_tenant'],
    [([, s]) => { s.manifest.time_origin = '2026-12-16T00:00:00.000Z'; }, 'clock_mismatch'],
    [([o]) => { o.items.reverse(); }, null] // arrival order does not change the fingerprint
  ]) {
    const pair = await fresh();
    change(pair);
    if (code) assert.throws(() => check(...pair), {code}); else assert.equal(check(...pair).rows.length, 9);
  }
  assert.notEqual(fingerprint([{order_id: 'A', x: 1}], 'order_id'), fingerprint([{order_id: 'A', x: 2}], 'order_id'));
});

test('the pull command works from a terminal and explains a block', async t => {
  const {urls, dir} = await setup(t, {support: {scenario: 'wrong_organization'}});
  const healthy = mock.support.create();
  const good = (await healthy.listen(0)).url;
  t.after(() => healthy.close());
  const cli = (...args) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, 'pull.cjs'), ...args], {env: {...process.env, MOCK_FEED_TOKEN: ''}});
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', status => resolve({status, stdout, stderr}));
  });
  const asOf = ['--as-of', AS_OF.toISOString()];
  const blocked = await cli(urls.orders, urls.support, path.join(dir, 'a'), ...asOf);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /^Blocked \(wrong_organization\): support account C7/);
  const ok = await cli(urls.orders, good, path.join(dir, 'b'), ...asOf);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).orders, 9);

  assert.throws(() => parseCli(['a', 'b']), /Usage/);
  assert.throws(() => parseCli(['a', 'b', 'c', '--as-of', 'noon']), /--as-of/);
  assert.throws(() => parseCli(['a', 'b', 'c', '--max-age-hours', '0']), /positive/);
  assert.throws(() => parseCli(['a', 'b', 'c', '--force']), /Unknown option/);
});

test('the one-command demo reports a verified run and a blocked run', async () => {
  const {attempt, approval} = require('./demo.cjs');
  assert.deepEqual((await approval()).map(step => step.result), [
    'review', 'Manager review required. Inspect tasks.json before using --approve.', 'created 2, verified 2',
    'created 0, verified 2', 'BLOCKED (snapshot_mismatch)']);
  const good = await attempt();
  assert.deepEqual([good.ok, good.summary.hit_rows, good.summary.customers, good.tasks.length], [true, 5, 4, 2]);
  assert.deepEqual(await attempt('missing_record', 'orders'),
    {ok: false, code: 'missing_record', message: 'orders incomplete, missing K5'});
});

// What happens to each system after the proposal is built -> why approval stops.
for (const [name, feed, after, code, message] of [
  ['an order disappears', 'orders', {scenario: 'missing_record'}, 'missing_record', /missing K5/],
  ['an order is reassigned to another customer', 'orders', {scenario: 'misassigned_customer'}, 'content_mismatch', /record K3/],
  ['a new ticket appears in a new snapshot', 'support', {scenario: 'snapshot_change'}, 'snapshot_mismatch', /snap-0002/],
  ['the support system serves an old snapshot', 'support', {scenario: 'stale'}, 'snapshot_mismatch', /snap-0000/],
  ['the order system publishes a consistent new export', 'orders', {capturedAt: '2026-12-18T12:30:00.000Z'}, 'source_changed', /orders system has changed.*content_sha256/],
  ['the order system is down', 'orders', null, 'unreachable', /orders feed unreachable/],
  ['the support system hangs forever', 'support', {scenario: 'timeout', failTimes: Infinity}, 'timeout', /support feed timeout/]
]) {
  test('approval is blocked when ' + name + ' after the proposal', async t => {
    const {dir, outDir, go, swap} = await setup(t);
    await go();
    const proposal = path.join(dir, 'proposal'), db = path.join(dir, 'demo.sqlite');
    run(outDir, proposal);
    await swap(feed, after);
    await assert.rejects(executeLive(outDir, proposal, db, '--approve', {asOf: AS_OF, ...FAST, retries: 1, timeoutMs: 100}),
      error => error.name === 'FeedProblem' && error.code === code && message.test(error.message));
    assert.equal(fs.existsSync(db), false, 'no ledger is created');
    // Putting the original system back makes the same proposal valid again.
    await swap(feed, {});
    assert.equal((await executeLive(outDir, proposal, db, '--approve', {asOf: AS_OF, ...FAST})).created, 2);
  });
}

test('approval is blocked when the snapshot has aged past the limit, or the saved folder was edited', async t => {
  const {dir, outDir, go} = await setup(t);
  await go();
  const proposal = path.join(dir, 'proposal'), db = path.join(dir, 'demo.sqlite');
  run(outDir, proposal);
  const live = options => executeLive(outDir, proposal, db, '--approve', {...FAST, ...options});
  await assert.rejects(live({asOf: new Date('2026-12-20T12:00:00.000Z')}), {code: 'stale'});

  const sourceFile = path.join(outDir, 'source.json'), original = fs.readFileSync(sourceFile, 'utf8');
  const edit = change => { const s = JSON.parse(original); change(s); fs.writeFileSync(sourceFile, JSON.stringify(s)); };
  edit(s => { s.feeds.orders.url = 'https://example.com'; });
  await assert.rejects(live({asOf: AS_OF}), {code: 'invalid_url'});
  edit(s => { delete s.feeds.support.content_sha256; });
  await assert.rejects(live({asOf: AS_OF}), {code: 'invalid_source'});
  fs.writeFileSync(sourceFile, 'not json');
  await assert.rejects(live({asOf: AS_OF}), {code: 'invalid_source'});
  fs.writeFileSync(sourceFile, original);

  // Saved data and proposal edited together so they still agree with each other.
  const accounts = path.join(outDir, 'accounts.csv');
  fs.writeFileSync(accounts, fs.readFileSync(accounts, 'utf8').replace('C1,false', 'C1,true'));
  const edited = path.join(dir, 'edited');
  run(outDir, edited);
  await assert.rejects(executeLive(outDir, edited, db, '--approve', {asOf: AS_OF, ...FAST}), {code: 'source_changed', message: /accounts\.csv/});
  assert.equal(fs.existsSync(db), false);
});

test('execute.cjs from a terminal rechecks pulled input and still accepts plain CSV input', async t => {
  const {dir, outDir, urls, swap} = await setup(t, {orders: {capturedAt: 'now'}, support: {capturedAt: 'now'}});
  await pull({ordersUrl: urls.orders, supportUrl: urls.support, outDir, ...FAST});
  const proposal = path.join(dir, 'proposal'), db = path.join(dir, 'demo.sqlite');
  run(outDir, proposal);
  const cli = (...args) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(root, 'execute.cjs'), ...args], {env: {...process.env, MOCK_FEED_TOKEN: ''}});
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', status => resolve({status, stdout, stderr}));
  });
  const first = await cli(outDir, proposal, db, '--approve');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).created, 2);

  await swap('support', {capturedAt: 'now', scenario: 'wrong_organization'});
  const blocked = await cli(outDir, proposal, path.join(dir, 'second.sqlite'), '--approve');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /^Blocked \(wrong_organization\)/m);
  assert.equal(fs.existsSync(path.join(dir, 'second.sqlite')), false);

  // The original CSV example has no source.json and needs no running feeds.
  const csvProposal = path.join(dir, 'csv-proposal');
  run(path.join(root, 'examples/incident'), csvProposal);
  const csv = await cli(path.join(root, 'examples/incident'), csvProposal, path.join(dir, 'csv.sqlite'), '--approve');
  assert.equal(csv.status, 0, csv.stderr);
  assert.equal(JSON.parse(csv.stdout).created, 2);
});

test('the mismatch message names the record, for either feed', async t => {
  const {urls} = await setup(t);
  const orders = await readFeed('orders', urls.orders, FAST), support = await readFeed('support', urls.support, FAST);
  orders.items[6].amount_cents = 1;
  assert.throws(() => verifyPair(orders, support, {asOf: AS_OF}), {code: 'content_mismatch', message: /orders record K7/});
  orders.items[6].amount_cents = 99002;
  support.items[2].ticket_status = 'open';
  assert.throws(() => verifyPair(orders, support, {asOf: AS_OF}), {code: 'content_mismatch', message: /support record C9/});
});

test('snapshots captured too far apart are refused even when each is fresh', async t => {
  const {go, outDir} = await setup(t, {support: {capturedAt: '2026-12-18T09:00:00.000Z'}}); // orders: 12:00
  await assert.rejects(go(), {code: 'snapshot_skew', message: /180 minutes apart, limit is 60/});
  assert.equal(fs.existsSync(outDir), false);
  assert.equal((await go({maxSkewMinutes: 240})).accounts, 4);
});

test('a larger page size reads generated data in fewer requests and the pipeline accepts it', async t => {
  const world = {dataset: 'synthetic', seed: 42, count: 2000};
  const {dir, outDir, go, urls} = await setup(t, {orders: world, support: world});
  let requests = 0;
  const counting = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (...args) => { requests++; return counting(...args); });
  assert.deepEqual([(await go({pageSize: 100})).orders, requests], [2000, 2 + 20 + 7]); // 2 manifests, 20 order pages, 7 account pages
  t.mock.restoreAll();
  const summary = run(outDir, path.join(dir, 'proposal'));
  assert.equal(summary.rows, 2000);
  // Same answer as the engine's own generator for this seed and size.
  const core = require('../../demo/core.js');
  assert.equal(summary.hit_rows, core.fixture('commerce', 2000, 42, 24).affected);
  await assert.rejects(readFeed('orders', urls.orders, {pageSize: 0}), /pageSize/);
  await assert.rejects(readFeed('orders', urls.orders, {pageSize: 500}), /pageSize/);
});

test('gateway errors are retried, other server errors are final', async t => {
  let calls = 0;
  const flaky = await fake(t, u => u.pathname === '/manifest'
    ? (++calls <= 2 ? {status: calls === 1 ? 502 : 504, body: {}} : {body: manifest()})
    : {body: page()});
  assert.equal((await readFeed('orders', flaky, FAST)).items.length, 1);
  assert.equal(calls, 3);
});
