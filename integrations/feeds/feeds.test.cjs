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
  const {dir, outDir, go, urls} = await setup(t);
  assert.deepEqual(await go(), {outDir, orders: 9, accounts: 4,
    snapshots: {orders: 'orders-incident-snap-0001', support: 'support-incident-snap-0001'}});
  for (const file of ['commitments.csv', 'accounts.csv']) {
    assert.equal(fs.readFileSync(path.join(outDir, file), 'utf8'),
      fs.readFileSync(path.join(root, 'examples/incident', file), 'utf8'), file);
  }
  // Same promised IDs as the CSV example, plus the mark that this folder came from live feeds.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')),
    {...JSON.parse(fs.readFileSync(path.join(root, 'examples/incident/manifest.json'), 'utf8')), pulled_from_feeds: true});
  assert.deepEqual(fs.readdirSync(dir), ['input']); // no leftover working folder
  const source = JSON.parse(fs.readFileSync(path.join(outDir, 'source.json'), 'utf8'));
  assert.equal(source.verified_as_of, AS_OF.toISOString());
  assert.equal(source.feeds.orders.records, 9);
  assert.equal(source.feeds.orders.total_cents, 605335);
  assert.match(source.feeds.support.content_sha256, /^[0-9a-f]{64}$/);

  const proposal = path.join(dir, 'proposal'), db = path.join(dir, 'demo.sqlite');
  const summary = run(outDir, proposal);
  // The proposal's evidence names the exact snapshot of each system it used.
  const evidence = JSON.parse(fs.readFileSync(path.join(proposal, 'evidence.json'), 'utf8'));
  assert.deepEqual(evidence.source.orders, {url: urls.orders, snapshot_id: 'orders-incident-snap-0001', batch_id: 'orders-incident-batch-0001',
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
  let requests = 0;
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (...args) => { requests++; return real(...args); });
  await assert.rejects(go({token: 'something-else'}), {code: 'unauthorized'});
  assert.equal(requests, 2); // one manifest request per feed, no retries
  t.mock.restoreAll();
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
  expected_count: 1, expected_ids: ['A'], content_sha256: 'a'.repeat(64), expected_checksums: {A: 'b'.repeat(64)}, expected_total_cents: 0, ...extra});
const page = (extra = {}) => ({feed: 'orders', snapshot_id: 's1', batch_id: 'b1', items: [{order_id: 'A'}], next_cursor: null, ...extra});

test('malformed answers from a source are refused', async t => {
  for (const [name, m, p, code] of [
    ['not JSON', 'oops', page(), 'invalid_response'],
    ['manifest for another feed', manifest({feed: 'support'}), page(), 'invalid_manifest'],
    ['count contradicts ID list', manifest({expected_count: 2}), page(), 'invalid_manifest'],
    ['repeated manifest ID', manifest({expected_count: 2, expected_ids: ['A', 'A']}), page(), 'invalid_manifest'],
    ['no fingerprint', manifest({content_sha256: undefined}), page(), 'invalid_manifest'],
    ['no control total', manifest({expected_total_cents: undefined}), page(), 'invalid_manifest'],
    ['fingerprint that is not text', manifest({expected_checksums: {A: {toString: 1}}}), page(), 'invalid_manifest'],
    ['inherited name used as an ID', manifest({expected_ids: ['constructor'], expected_checksums: {}}), page(), 'invalid_manifest'],
    ['snapshot ID that is not text', manifest(), page({snapshot_id: {toString: 1}}), 'invalid_page'],
    ['error code that is not text', manifest(), {status: 400, body: {error: {code: {toString: 1}}}}, 'http_error'],
    ['null page', manifest(), {body: null}, 'invalid_page'],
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
    [([o]) => { o.items[0].amount_cents = 1e10 + 1; }, 'invalid_record'],
    [([o]) => { o.items[0].customer_id = 'C8,C1'; }, 'invalid_record'], // a comma would corrupt the saved CSV
    [([o]) => { o.items[0].resource_id = 'R1\nR2'; }, 'invalid_record'],
    [([o]) => { o.items[0].promised_deadline_at = '+275000-01-01T00:00:00.000Z'; }, 'invalid_record'],
    [([, s]) => { s.items[0].organization_id = {toString: 1}; }, 'invalid_record'], // must block, not crash
    [([o]) => { o.items[0] = null; }, 'invalid_record'],
    [([o]) => { o.items.push({...o.items[0], order_id: 'K77'}); }, 'unexpected_record'],
    [([o]) => { o.manifest.expected_total_cents += 1; }, 'total_mismatch'],
    [([o]) => { o.manifest.content_sha256 = 'a'.repeat(64); }, 'content_mismatch'], // manifest contradicts itself
    [([o]) => { o.items[0].__proto__ = {hidden: 1}; Object.defineProperty(o.items[0], '__proto__', {value: 'x', enumerable: true}); }, 'content_mismatch'],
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

for (const feed of ['orders', 'support']) {
  test(feed + ' row time must fit its own snapshot even with fully matching fingerprints', async t => {
    const {createFeed} = require('../../mock-feeds/shared/feed.cjs');
    const {loadWorld} = require('../../mock-feeds/shared/dataset.cjs');
    const {dir, urls, go} = await setup(t);
    const capturedAt = '2026-12-18T11:59:00.000Z';
    const read = updatedAt => {
      const getFeed = name => {
        // The companion source is newer. A comparison with the later capture would miss the error.
        const world = loadWorld(name === feed ? {capturedAt} : {});
        if (name === feed) {
          const record = (name === 'orders' ? world.commitments : world.accounts)[0];
          if (updatedAt === undefined) delete record.updated_at;
          else record.updated_at = updatedAt;
        }
        return createFeed({feed: name, world, pageSize: 10});
      };
      const sources = {[urls.orders]: getFeed('orders'), [urls.support]: getFeed('support')};
      return go({getJson: async url => {
        const {origin, pathname} = new URL(url);
        const source = sources[origin];
        return pathname === '/manifest' ? source.manifest : source.page().body;
      }});
    };
    for (const update of ['2026-12-18T11:59:00.001Z', undefined, 'today', '2026-12-18T11:59:00Z']) {
      await assert.rejects(read(update), {code: 'invalid_record'});
      assert.deepEqual(fs.readdirSync(dir), []);
    }
    assert.equal((await read(capturedAt)).orders, 9);
  });
}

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
    await assert.rejects(executeLive(outDir, proposal, db, '--approve', {asOf: AS_OF, ...FAST, retries: 1, timeoutMs: code === 'timeout' ? 100 : FAST.timeoutMs}),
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

// ---- Defects found by an independent adversarial review ----

test('a pull that fails while saving leaves nothing behind, under any name', async t => {
  const {dir, outDir, go} = await setup(t);
  const real = fs.writeFileSync;
  let writes = 0;
  t.mock.method(fs, 'writeFileSync', (...args) => { if (++writes === 3) throw Error('disk full'); return real(...args); });
  await assert.rejects(go(), /disk full/);
  t.mock.restoreAll();
  assert.deepEqual(fs.readdirSync(dir), []); // no input folder and no hidden partial folder
  assert.equal((await go()).orders, 9);       // and the same name can be used again
});

test('pulled input can never pass as plain CSV input, even with source.json removed', async t => {
  const {dir, outDir, go, swap} = await setup(t);
  await go();
  // What a crash between writes used to leave: the CSV files and manifest, no source.json.
  fs.rmSync(path.join(outDir, 'source.json'));
  const proposal = path.join(dir, 'proposal'), db = path.join(dir, 'demo.sqlite');
  run(outDir, proposal);
  await swap('orders', null);
  await swap('support', null);
  await assert.rejects(executeLive(outDir, proposal, db, '--approve', FAST), {code: 'invalid_source'});
  assert.throws(() => execute(outDir, proposal, db, '--approve'), /Use executeLive/);
  assert.equal(fs.existsSync(db), false);
});

test('approval refuses a folder whose recorded source address was changed', async t => {
  const original = await setup(t), replica = await setup(t); // identical data at different addresses
  await original.go();
  const proposal = path.join(original.dir, 'proposal'), db = path.join(original.dir, 'demo.sqlite');
  run(original.outDir, proposal);
  const file = path.join(original.outDir, 'source.json');
  const source = JSON.parse(fs.readFileSync(file, 'utf8'));
  source.feeds.orders.url = replica.urls.orders;
  source.feeds.support.url = replica.urls.support;
  fs.writeFileSync(file, JSON.stringify(source, null, 2) + '\n');
  await assert.rejects(executeLive(original.outDir, proposal, db, '--approve', {...FAST, asOf: AS_OF}), /evidence changed/);
  assert.equal(fs.existsSync(db), false);
  fs.writeFileSync(file, '{}\n');
  assert.throws(() => run(original.outDir, path.join(original.dir, 'second')), /Invalid source.json/);
});

// A server whose every answer is scripted, including headers and delays.
async function scripted(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}
const json = (res, body, status = 200, headers = {}) => { res.writeHead(status, {'content-type': 'application/json', ...headers}); res.end(JSON.stringify(body)); };

test('a feed cannot redirect the reader to another address', async t => {
  const {urls, outDir} = await setup(t);
  const redirecting = await scripted(t, (req, res) => { res.writeHead(302, {location: urls.orders + req.url}); res.end(); });
  await assert.rejects(pull({ordersUrl: redirecting, supportUrl: urls.support, outDir, asOf: AS_OF, ...FAST}), {code: 'redirect_refused'});
  assert.equal(fs.existsSync(outDir), false);
});

test('a slow feed is cut off by the overall deadline, an oversized answer by the size limit', async t => {
  const slow = await scripted(t, (req, res) => setTimeout(() => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/manifest') return json(res, manifest({expected_count: 3, expected_ids: ['A', 'B', 'C'], expected_checksums: {A: 'b'.repeat(64), B: 'b'.repeat(64), C: 'b'.repeat(64)}}));
    const n = Number(u.searchParams.get('cursor') ?? 0);
    json(res, page({items: [{order_id: 'ABC'[n]}], next_cursor: n < 2 ? String(n + 1) : null}));
  }, 60));
  // Every request is inside its own timeout, yet together they take too long.
  const started = Date.now();
  await assert.rejects(readFeed('orders', slow, {...FAST, deadlineMs: 150}), {code: 'deadline_exceeded'});
  assert.ok(Date.now() - started < 1000);
  assert.equal((await readFeed('orders', slow, FAST)).items.length, 3); // fine without the tight deadline

  const huge = await scripted(t, (req, res) => json(res, {...manifest(), padding: 'x'.repeat(5000)}));
  await assert.rejects(readFeed('orders', huge, {...FAST, maxBytes: 1000}), {code: 'response_too_large'});
  const endless = await scripted(t, (req, res) => { res.writeHead(200, {'content-type': 'application/json'}); const drip = setInterval(() => res.write('x'.repeat(4096)), 1); res.on('close', () => clearInterval(drip)); });
  await assert.rejects(readFeed('orders', endless, {...FAST, maxBytes: 20000}), {code: 'response_too_large'});
  await assert.rejects(readFeed('orders', slow, {maxBytes: 0}), /maxBytes/);
});

test('a cursor reused later in the read is caught, and one page cannot carry unlimited records', async t => {
  const ids = ['A', 'B', 'C', 'D', 'E'], sums = Object.fromEntries(ids.map(id => [id, 'b'.repeat(64)]));
  const next = {start: 'c1', c1: 'c2', c2: 'c1'}; // c1 comes back two pages later
  const looping = await scripted(t, (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/manifest') return json(res, manifest({expected_count: 5, expected_ids: ids, expected_checksums: sums}));
    const at = u.searchParams.get('cursor') ?? 'start';
    json(res, page({items: [{order_id: ids[['start', 'c1', 'c2'].indexOf(at)]}], next_cursor: next[at]}));
  });
  await assert.rejects(readFeed('orders', looping, FAST), {code: 'repeated_cursor'});
  const stuffed = await scripted(t, (req, res) => req.url === '/manifest' ? json(res, manifest())
    : json(res, page({items: Array.from({length: 6}, (_, i) => ({order_id: 'X' + i}))})));
  await assert.rejects(readFeed('orders', stuffed, {...FAST, maxPageRecords: 5}), {code: 'invalid_page'});
});

test('the wait a feed asks for with Retry-After is honoured, up to the limit', async t => {
  const {urls} = await setup(t, {orders: {scenario: 'temporary_failure'}});
  const waits = [];
  const sleep = async ms => { waits.push(ms); };
  assert.equal((await readFeed('orders', urls.orders, {...FAST, maxWaitMs: 5000, sleep})).items.length, 9);
  assert.deepEqual(waits, [1000, 1000]); // the feed said 1 second, twice
  waits.length = 0;
  await readFeed('orders', urls.orders, {...FAST, maxWaitMs: 5000, sleep}); // fault already used up
  assert.deepEqual(waits, []);
});

test('a read continues after the source restarts mid-way, with no record lost or repeated', async t => {
  const {urls, swap, dir, outDir} = await setup(t, {orders: {scenario: 'temporary_failure'}});
  let waits = 0;
  // The order system fails on page two. While the reader waits, it is restarted.
  // The reader may need one more attempt, because its old connection is gone.
  const sleep = async () => { if (waits++ === 0) await swap('orders', {}); };
  const result = await pull({ordersUrl: urls.orders, supportUrl: urls.support, outDir, asOf: AS_OF, ...FAST, sleep});
  assert.ok(waits >= 1 && waits <= 3, 'waits ' + waits);
  assert.equal(result.orders, 9);
  assert.equal(fs.readFileSync(path.join(outDir, 'commitments.csv'), 'utf8'),
    fs.readFileSync(path.join(root, 'examples/incident/commitments.csv'), 'utf8'));
  assert.equal(run(outDir, path.join(dir, 'proposal')).hit_rows, 5);
});

test('checking sixty thousand IDs stays fast', () => {
  const ids = Array.from({length: 60000}, (_, i) => 'K' + i);
  const read = feed => ({feed, items: [], manifest: {tenant: 'demo', expected_ids: ids, expected_count: ids.length}});
  const orders = read('orders');
  orders.items = ids.slice(1).map(id => ({order_id: id}));
  const started = Date.now();
  assert.throws(() => verifyPair(orders, read('support'), {asOf: AS_OF}), {code: 'missing_record', message: /missing K0/});
  orders.items = [...ids, 'K-extra'].map(id => ({order_id: id}));
  assert.throws(() => verifyPair(orders, read('support'), {asOf: AS_OF}), {code: 'unexpected_record'});
  assert.ok(Date.now() - started < 1000, 'took ' + (Date.now() - started) + ' ms');
});
