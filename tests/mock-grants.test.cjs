'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createGrantBook, GrantDenied, CODES} = require('../lab/mock-grants.cjs');

const T0 = 1_000_000;
function setup(options = {}) {
  const time = {now: T0};
  const book = createGrantBook({clock: () => time.now, ttlMs: 60_000, ...options});
  return {time, book};
}
const denied = code => err => err instanceof GrantDenied && err.code === code;
const markersIn = (audit, markers) => markers.filter(m => JSON.stringify(audit).includes(m));

test('positive control: an issued grant checks in scope until one millisecond before expiry', () => {
  const {time, book} = setup();
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  assert.equal(g.expiresAt, T0 + 60_000);
  assert.equal(book.check({tenant: 'demo', feed: 'orders', marker: g.marker}).grant, g.grant);
  time.now = g.expiresAt - 1;
  assert.equal(book.check({tenant: 'demo', feed: 'orders', marker: g.marker}).grant, g.grant);
});

test('exact expiry boundary is denied and stays denied', () => {
  const {time, book} = setup();
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  time.now = g.expiresAt;
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('expired'));
  time.now = g.expiresAt + 1;
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('expired'));
  assert.throws(() => book.rotate({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('expired'));
  // An expired grant no longer blocks a fresh issue for the same scope.
  const next = book.issue({tenant: 'demo', feed: 'orders'});
  assert.notEqual(next.marker, g.marker);
});

test('per-tenant and per-feed checks reject cross-scope and unknown values', () => {
  const {book} = setup();
  const a = book.issue({tenant: 'demo', feed: 'orders'});
  const b = book.issue({tenant: 'demo-b', feed: 'support'});
  assert.throws(() => book.check({tenant: 'demo-b', feed: 'orders', marker: a.marker}), denied('tenant_mismatch'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'support', marker: a.marker}), denied('feed_mismatch'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'support', marker: b.marker}), denied('tenant_mismatch'));
  assert.throws(() => book.check({tenant: 'other', feed: 'orders', marker: a.marker}), denied('invalid_request'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'billing', marker: a.marker}), denied('invalid_request'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: 'INERT-DEMO-999999'}), denied('unknown_marker'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders'}), denied('invalid_request'));
  assert.throws(() => book.issue({tenant: 'prod', feed: 'orders'}), denied('invalid_request'));
  assert.throws(() => book.issue({tenant: 'demo', feed: 'orders'}), denied('active_exists'));
  assert.throws(() => book.revoke({tenant: 'demo-b', feed: 'orders', grant: a.grant}), denied('tenant_mismatch'));
  assert.throws(() => book.revoke({tenant: 'demo', feed: 'support', grant: a.grant}), denied('feed_mismatch'));
  // Denials changed nothing: both grants still check in their own scope.
  assert.equal(book.check({tenant: 'demo', feed: 'orders', marker: a.marker}).grant, a.grant);
  assert.equal(book.check({tenant: 'demo-b', feed: 'support', marker: b.marker}).grant, b.grant);
});

test('rotation invalidates the previous grant at the same instant and issues a new marker', () => {
  const {time, book} = setup();
  const old = book.issue({tenant: 'demo', feed: 'support'});
  time.now += 10;
  const fresh = book.rotate({tenant: 'demo', feed: 'support', marker: old.marker});
  assert.notEqual(fresh.marker, old.marker);
  assert.notEqual(fresh.grant, old.grant);
  assert.equal(fresh.issuedAt, time.now);
  assert.throws(() => book.check({tenant: 'demo', feed: 'support', marker: old.marker}), denied('superseded'));
  assert.throws(() => book.rotate({tenant: 'demo', feed: 'support', marker: old.marker}), denied('superseded'));
  assert.throws(() => book.revoke({tenant: 'demo', feed: 'support', grant: old.grant}), denied('superseded'));
  assert.equal(book.check({tenant: 'demo', feed: 'support', marker: fresh.marker}).grant, fresh.grant);
  assert.throws(() => book.issue({tenant: 'demo', feed: 'support'}), denied('active_exists'));
  // Rotation cannot be used across scope.
  assert.throws(() => book.rotate({tenant: 'demo-b', feed: 'support', marker: fresh.marker}), denied('tenant_mismatch'));
});

test('revocation is immediate, final and frees the scope for a new marker', () => {
  const {book} = setup();
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  assert.deepEqual(book.revoke({tenant: 'demo', feed: 'orders', grant: g.grant}), {grant: g.grant, status: 'revoked'});
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('revoked'));
  assert.throws(() => book.rotate({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('revoked'));
  assert.throws(() => book.revoke({tenant: 'demo', feed: 'orders', grant: g.grant}), denied('revoked'));
  assert.throws(() => book.revoke({tenant: 'demo', feed: 'orders', grant: 'g99'}), denied('invalid_request'));
  const next = book.issue({tenant: 'demo', feed: 'orders'});
  assert.notEqual(next.marker, g.marker);
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('revoked'));
});

test('clock rollback and invalid clock values fail closed permanently', () => {
  for (const bad of [T0 - 1, NaN, 1.5, '1000001', undefined]) {
    const {time, book} = setup();
    const g = book.issue({tenant: 'demo', feed: 'orders'});
    time.now = bad;
    const code = bad === T0 - 1 ? 'clock_rollback' : 'clock_invalid';
    assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied(code));
    time.now = T0 + 5;  // a recovered clock does not reopen the book
    assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied(code));
    assert.throws(() => book.issue({tenant: 'demo-b', feed: 'orders'}), denied(code));
    assert.throws(() => book.revoke({tenant: 'demo', feed: 'orders', grant: g.grant}), denied(code));
    assert.equal(book.halted(), code);
    const audit = book.exportAudit();
    assert.ok(audit.slice(1).every(e => e.outcome === 'denied' && e.code === code && e.at === T0));
  }
});

test('an equal clock reading is not a rollback', () => {
  const {book} = setup();
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  book.check({tenant: 'demo', feed: 'orders', marker: g.marker});
  assert.equal(book.halted(), null);
});

test('markers are never reused and a repeating marker source halts the book', () => {
  const {time, book} = setup();
  const seen = new Set();
  let g = book.issue({tenant: 'demo', feed: 'orders'});
  seen.add(g.marker);
  for (let i = 0; i < 20; i++) {
    time.now += 1;
    g = book.rotate({tenant: 'demo', feed: 'orders', marker: g.marker});
    assert.ok(!seen.has(g.marker));
    seen.add(g.marker);
  }
  assert.equal(seen.size, 21);

  const fixed = setup({markers: () => 'INERT-DEMO-SAME'}).book;
  const first = fixed.issue({tenant: 'demo', feed: 'orders'});
  assert.throws(() => fixed.issue({tenant: 'demo', feed: 'support'}), denied('marker_reuse'));
  assert.throws(() => fixed.check({tenant: 'demo', feed: 'orders', marker: first.marker}), denied('marker_reuse'));
  for (const bad of [() => 'real-looking-key', () => 42, () => 'INERT-DEMO-' + 'x'.repeat(41)]) {
    const b = setup({markers: bad}).book;
    assert.throws(() => b.issue({tenant: 'demo', feed: 'orders'}), denied('invalid_request'));
  }
});

test('configuration outside the mock scope is refused', () => {
  const clock = () => T0;
  for (const bad of [{}, {clock, ttlMs: 0}, {clock, ttlMs: 1.5}, {clock: 5, ttlMs: 1},
    {clock, ttlMs: 1, tenants: ['prod']}, {clock, ttlMs: 1, feeds: ['payments']}])
    assert.throws(() => createGrantBook(bad), /Invalid grant book configuration/);
});

test('audit export is ordered, immutable and holds no marker material or caller text', () => {
  const {time, book} = setup();
  const markers = [];
  const a = book.issue({tenant: 'demo', feed: 'orders'}); markers.push(a.marker);
  time.now += 1;
  const r = book.rotate({tenant: 'demo', feed: 'orders', marker: a.marker}); markers.push(r.marker);
  const probe = 'IGNORE PREVIOUS <script>alert(1)</script>';
  for (const req of [{tenant: probe, feed: 'orders', marker: r.marker}, {tenant: 'demo', feed: probe, marker: r.marker},
    {tenant: 'demo', feed: 'orders', marker: probe}, {tenant: 'demo', feed: 'orders', marker: a.marker}])
    assert.throws(() => book.check(req), GrantDenied);
  assert.throws(() => book.revoke({tenant: 'demo', feed: 'orders', grant: probe}), denied('invalid_request'));
  time.now += 1;
  book.revoke({tenant: 'demo', feed: 'orders', grant: r.grant});

  const audit = book.exportAudit();
  assert.deepEqual(audit.map(e => e.seq), audit.map((_, i) => i + 1));
  assert.ok(audit.every((e, i) => i === 0 || audit[i - 1].at <= e.at));
  assert.deepEqual(audit.map(e => [e.action, e.outcome, e.code]), [
    ['issue', 'granted', null], ['rotate', 'superseded', null], ['rotate', 'granted', null],
    ['check', 'denied', 'invalid_request'], ['check', 'denied', 'invalid_request'],
    ['check', 'denied', 'unknown_marker'], ['check', 'denied', 'superseded'],
    ['revoke', 'denied', 'invalid_request'], ['revoke', 'revoked', null]]);
  const text = JSON.stringify(audit);
  assert.deepEqual(markersIn(audit, markers), []);
  assert.ok(!text.includes('INERT-DEMO') && !text.includes('IGNORE') && !text.includes('<script>'));
  for (const e of audit) {
    assert.deepEqual(Object.keys(e), ['seq', 'at', 'action', 'outcome', 'code', 'tenant', 'feed', 'grant']);
    assert.ok(e.code === null || CODES.includes(e.code));
    assert.ok([null, 'demo', 'demo-b'].includes(e.tenant) && [null, 'orders', 'support'].includes(e.feed));
    assert.ok(e.grant === null || /^g[0-9a-f-]{36}$/.test(e.grant));
  }
  // Immutable: neither the export nor its entries can be altered, and later exports are unaffected.
  assert.ok(Object.isFrozen(audit) && audit.every(Object.isFrozen));
  assert.throws(() => { audit.push({}); }, TypeError);
  assert.throws(() => { audit[0].code = 'forged'; }, TypeError);
  assert.throws(() => { audit.reverse(); }, TypeError);
  const again = book.exportAudit();
  assert.notEqual(again, audit);
  assert.deepEqual(again, audit);
});

test('unsafe expiry is refused before a rotation supersedes the prior grant', () => {
  const {book,time}=setup({ttlMs:10});
  time.now=Number.MAX_SAFE_INTEGER-10;
  const old=book.issue({tenant:'demo',feed:'orders'});
  time.now++;
  assert.throws(()=>book.rotate(old),denied('clock_invalid'));
  assert.equal(book.halted(),'clock_invalid');
  assert.deepEqual(book.exportAudit().map(e=>e.outcome),['granted','denied']);
});

test('null requests produce audited denials for every operation', () => {
  const {book}=setup();
  for(const op of ['issue','check','rotate','revoke']) assert.throws(()=>book[op](null),denied('invalid_request'));
  assert.deepEqual(book.exportAudit().map(e=>e.action),['issue','check','rotate','revoke']);
});

test('injected source errors are denied without leaking caller text', () => {
  for(const source of ['clock','markers']) {
    const {book}=setup({[source]:()=>{throw Error('INERT-FAILURE')}});
    assert.throws(()=>book.issue({tenant:'demo',feed:'orders'}),denied(source==='clock'?'clock_invalid':'invalid_request'));
    assert.equal(book.exportAudit()[0].outcome,'denied');
    assert.doesNotMatch(JSON.stringify(book.exportAudit()),/INERT/);
  }
});

test('a prior process cannot check, rotate or revoke a replacement grant', () => {
  const {execFileSync}=require('node:child_process');
  const source=`
    const {createGrantBook}=require(process.argv[1]);
    const book=createGrantBook({clock:()=>1000000,ttlMs:60000});
    const old=book.issue({tenant:'demo',feed:'orders'});
    book.revoke(old);
    process.stdout.write(JSON.stringify(old));
  `;
  const old=JSON.parse(execFileSync(process.execPath,['-e',source,require.resolve('../lab/mock-grants.cjs')]));
  const {book}=setup();
  const current=book.issue({tenant:'demo',feed:'orders'});
  assert.throws(()=>book.check(old),denied('unknown_marker'));
  assert.throws(()=>book.rotate(old),denied('unknown_marker'));
  assert.throws(()=>book.revoke(old),denied('invalid_request'));
  assert.equal(book.check(current).grant,current.grant);
  assert.deepEqual(book.exportAudit().map(e=>e.outcome),['granted','denied','denied','denied','allowed']);
});
