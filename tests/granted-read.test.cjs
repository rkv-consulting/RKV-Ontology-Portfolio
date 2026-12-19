'use strict';
// Opt-in grant-checked reads over the real loopback mock feeds. Synthetic only:
// inert INERT-DEMO markers, an injected clock, no credentials or external network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mock = {orders: require('../mock-feeds/orders/server.cjs'), support: require('../mock-feeds/support/server.cjs')};
const {readFeed, FeedProblem} = require('../integrations/feeds/read.cjs');
const {readFeedGranted} = require('../integrations/feeds/granted-read.cjs');
const {createGrantBook} = require('../lab/mock-grants.cjs');

const FAST = {timeoutMs: 300, retries: 3, backoffMs: 5, maxWaitMs: 10, pageSize: 2};
const T0 = 1_000_000, TTL = 60_000;
const EXPECTED = {orders: 9, support: 4};

// Builds the mock server while keeping its request handler, so the same handler can be
// reached in-process when the environment forbids binding a loopback port.
function createWithHandler(feed, options) {
  const original = http.createServer;
  let handler;
  http.createServer = (...args) => { handler = args.find(a => typeof a === 'function'); return original.apply(http, args); };
  try { return {server: mock[feed].create(options), handler}; } finally { http.createServer = original; }
}
function dispatch(handler, target, init) {
  const url = new URL(target);
  const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return new Promise(resolve => {
    let status = 200, head = {};
    handler({method: init.method ?? 'GET', url: url.pathname + url.search, headers, socket: {destroy() {}, once() {}}},
      {writeHead(code, h) { status = code; head = h; }, end(body) { resolve(new Response(body, {status, headers: head})); }});
  });
}

// Starts one mock feed, a grant book on a test clock, and records every outgoing request.
async function setup(t, feed, serverOptions = {}) {
  const {server, handler} = createWithHandler(feed, serverOptions);
  let url, inProcess = false;
  try {
    ({url} = await server.listen(0));
    t.after(() => server.close());
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    url = 'http://127.0.0.1:' + mock[feed].DEFAULT_PORT; // never bound; handled in-process
    inProcess = true;
  }
  t.diagnostic('transport=' + (inProcess ? 'in-process-loopback-handler' : 'loopback-socket'));
  const time = {now: T0};
  const book = createGrantBook({clock: () => time.now, ttlMs: TTL});
  const sent = [];
  const hooks = {onResponse: null};
  const original = globalThis.fetch;
  globalThis.fetch = async (target, init = {}) => {
    sent.push(JSON.stringify({url: String(target), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ?? null}));
    const response = inProcess ? await dispatch(handler, String(target), init) : await original(target, init);
    hooks.onResponse?.(sent.length, String(target), response.status);
    return response;
  };
  t.after(() => { globalThis.fetch = original; });
  return {url, time, book, sent, hooks};
}
const grantDenied = code => error => error instanceof FeedProblem && error.code === 'grant_denied' && error.grantCode === code;
const noLeak = (marker, ...things) => things.forEach(x => assert.ok(!String(x).includes(marker), 'marker leaked'));
const errorText = error => [error.message, error.stack, JSON.stringify(error)].join('\n');

for (const feed of ['orders', 'support']) {
  test(feed + ': a valid demo grant reads every record, checking before each request and before returning', async t => {
    const {url, book, sent} = await setup(t, feed);
    const g = book.issue({tenant: 'demo', feed});
    const result = await readFeedGranted(feed, url, {grants: book, marker: g.marker, ...FAST});
    assert.equal(result.items.length, EXPECTED[feed]);
    assert.equal(result.manifest.tenant, 'demo');
    assert.equal(result.grant.id, g.grant);
    // One check per request plus the final check before records are returned.
    assert.equal(result.grant.checks, sent.length + 1);
    const allowed = book.exportAudit().filter(e => e.action === 'check' && e.outcome === 'allowed');
    assert.equal(allowed.length, sent.length + 1);
    // Same records as the plain reader; the marker is never sent or returned.
    const plain = await readFeed(feed, url, FAST);
    assert.deepEqual(result.items, plain.items);
    noLeak(g.marker, ...sent, JSON.stringify(result), JSON.stringify(book.exportAudit()));
    sent.forEach(s => assert.match(JSON.parse(s).url, /^http:\/\/127\.0\.0\.1:\d+\//));
  });

  test(feed + ': wrong feed, wrong tenant and unknown markers are denied before any request', async t => {
    const {url, book, sent} = await setup(t, feed);
    const other = feed === 'orders' ? 'support' : 'orders';
    const wrongFeed = book.issue({tenant: 'demo', feed: other});
    const wrongTenant = book.issue({tenant: 'demo-b', feed});
    await assert.rejects(readFeedGranted(feed, url, {grants: book, marker: wrongFeed.marker, ...FAST}), grantDenied('feed_mismatch'));
    await assert.rejects(readFeedGranted(feed, url, {grants: book, marker: wrongTenant.marker, ...FAST}), grantDenied('tenant_mismatch'));
    await assert.rejects(readFeedGranted(feed, url, {grants: book, marker: 'INERT-DEMO-nope', ...FAST}), grantDenied('unknown_marker'));
    await assert.rejects(readFeedGranted(feed, url, {grants: book, marker: undefined, ...FAST}), grantDenied('invalid_request'));
    assert.equal(sent.length, 0);
  });

  test(feed + ': expiry mid-read is denied before the next request with no partial records', async t => {
    const {url, time, book, sent, hooks} = await setup(t, feed);
    const g = book.issue({tenant: 'demo', feed});
    hooks.onResponse = n => { if (n === 2) time.now = g.expiresAt; };
    let error;
    const result = await readFeedGranted(feed, url, {grants: book, marker: g.marker, ...FAST}).catch(e => { error = e; });
    assert.equal(result, undefined);
    assert.ok(grantDenied('expired')(error));
    assert.equal(sent.length, 2); // nothing requested after the denial
    noLeak(g.marker, errorText(error), ...sent);
  });

  test(feed + ': rotation mid-read supersedes the presented marker and stops the read', async t => {
    const {url, book, sent, hooks} = await setup(t, feed);
    const g = book.issue({tenant: 'demo', feed});
    let next;
    hooks.onResponse = n => { if (n === 1) next = book.rotate({tenant: 'demo', feed, marker: g.marker}); };
    let error;
    await readFeedGranted(feed, url, {grants: book, marker: g.marker, ...FAST}).catch(e => { error = e; });
    assert.ok(grantDenied('superseded')(error));
    assert.equal(sent.length, 1);
    noLeak(g.marker, errorText(error), ...sent);
    noLeak(next.marker, errorText(error), ...sent);
  });

  test(feed + ': revocation mid-read is denied and revocation during the last request blocks the return', async t => {
    const {url, book, sent, hooks} = await setup(t, feed);
    const first = book.issue({tenant: 'demo', feed});
    hooks.onResponse = n => { if (n === 2) book.revoke({tenant: 'demo', feed, grant: first.grant}); };
    let error;
    await readFeedGranted(feed, url, {grants: book, marker: first.marker, ...FAST}).catch(e => { error = e; });
    assert.ok(grantDenied('revoked')(error));
    assert.equal(sent.length, 2);
    // Revoke while the final page is in flight: every request was allowed, the return is not.
    const total = 1 + Math.ceil(EXPECTED[feed] / FAST.pageSize);
    const last = book.issue({tenant: 'demo', feed});
    sent.length = 0;
    hooks.onResponse = n => { if (n === total) book.revoke({tenant: 'demo', feed, grant: last.grant}); };
    error = undefined;
    const result = await readFeedGranted(feed, url, {grants: book, marker: last.marker, ...FAST}).catch(e => { error = e; });
    assert.equal(result, undefined);
    assert.ok(grantDenied('revoked')(error));
    assert.equal(sent.length, total);
    noLeak(last.marker, errorText(error), ...sent);
  });
}

test('orders: retries are each grant-checked and succeed while the grant holds', async t => {
  const {url, book, sent} = await setup(t, 'orders', {scenario: 'temporary_failure'});
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  const result = await readFeedGranted('orders', url, {grants: book, marker: g.marker, ...FAST});
  assert.equal(result.items.length, 9);
  assert.equal(sent.length, 1 + 5 + 2); // manifest, five pages, two retried 503s
  assert.equal(result.grant.checks, sent.length + 1);
});

test('support: expiry during retry backoff denies the retry before it is sent', async t => {
  const {url, time, book, sent} = await setup(t, 'support', {scenario: 'rate_limited'});
  const g = book.issue({tenant: 'demo', feed: 'support'});
  const sleep = async () => { time.now = g.expiresAt + 1; };
  let error;
  await readFeedGranted('support', url, {grants: book, marker: g.marker, ...FAST, sleep}).catch(e => { error = e; });
  assert.ok(grantDenied('expired')(error));
  assert.equal(sent.length, 3); // manifest, page 1, then the rate-limited page 2; no retry sent
  assert.equal(book.exportAudit().filter(e => e.action === "check").length, 4); // the fourth check is the denied retry
  noLeak(g.marker, errorText(error), ...sent);
});

test('failing control: the plain reader returns every record despite the same mid-read revocation', async t => {
  // Proves the denials above come from the grant gate, not from the feed or reader.
  const {url, book, hooks} = await setup(t, 'orders');
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  hooks.onResponse = n => { if (n === 2) book.revoke({tenant: 'demo', feed: 'orders', grant: g.grant}); };
  const plain = await readFeed('orders', url, FAST);
  assert.equal(plain.items.length, 9);
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), {code: 'revoked'});
});

test('existing callers are unchanged and unsafe granted options are refused', async t => {
  const {url, book, sent} = await setup(t, 'orders');
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  assert.equal((await readFeed('orders', url, FAST)).items.length, 9); // no gate, same shape
  await assert.rejects(readFeed('orders', url, {...FAST, beforeRequest: 1}), /beforeRequest must be a function/);
  await assert.rejects(readFeed('orders', url, {...FAST, beforeRequest() {}, getJson: async () => ({})}), /cannot be combined/);
  const before = sent.length;
  await assert.rejects(readFeedGranted('orders', url, {grants: book, marker: g.marker, getJson: async () => ({})}), /getJson is not accepted/);
  await assert.rejects(readFeedGranted('orders', url, {grants: book, marker: g.marker, tenant: 'demo-b'}), /tenant is not accepted/);
  await assert.rejects(readFeedGranted('orders', url, {grants: {}, marker: g.marker}), /grant book/);
  await assert.rejects(readFeedGranted('orders', 'http://192.0.2.1:4101', {grants: book, marker: g.marker}), {code: 'invalid_url'});
  await assert.rejects(readFeedGranted('orders', url, {grants: book, marker: g.marker, token: 'x' + g.marker}), grantDenied('invalid_request'));
  assert.equal(sent.length, before);
});

test('non-string token cannot be coerced into an outgoing marker', async t => {
  const {url, book, sent} = await setup(t,'orders');
  const g = book.issue({tenant:'demo',feed:'orders'});
  for (const token of [[g.marker], {toString:()=>g.marker}]) {
    await assert.rejects(readFeedGranted('orders',url,{grants:book,marker:g.marker,token}),grantDenied('invalid_request'));
  }
  assert.equal(sent.length,0);
});

test('a different grant marker is never sent as a feed token', async t => {
  const {url, book, sent} = await setup(t,'orders');
  const current = book.issue({tenant:'demo',feed:'orders'});
  const other = book.issue({tenant:'demo-b',feed:'support'});
  for(const token of [other.marker,'prefix-'+other.marker]) {
    await assert.rejects(readFeedGranted('orders',url,{grants:book,marker:current.marker,token}),grantDenied('invalid_request'));
  }
  assert.equal(sent.length,0);
});
