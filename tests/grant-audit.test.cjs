'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {createAuditedGrantBook, AuditStorageError, GrantDenied} = require('../lab/grant-audit.cjs');

const T0 = 2_000_000;
const dirs = [];
process.on('exit', () => dirs.forEach(d => fs.rmSync(d, {recursive: true, force: true})));
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-audit-'));
  dirs.push(dir);
  return path.join(dir, 'audit.db');
}
function open(file, time, extra = {}) {
  return createAuditedGrantBook({file, clock: () => time.now, ttlMs: 60_000, ...extra});
}
const denied = code => err => err instanceof GrantDenied && err.code === code;
const storage = code => err => err instanceof AuditStorageError && err.code === code;
const shape = rows => rows.map(r => [r.action, r.outcome, r.code]);
// Every byte SQLite left on disk for this database, journal included.
function rawBytes(file) {
  return [file, file + '-journal', file + '-wal'].filter(f => fs.existsSync(f))
    .map(f => fs.readFileSync(f).toString('latin1')).join('');
}
function rows(file) {
  const db = new DatabaseSync(file);
  try { return db.prepare('SELECT * FROM grant_audit ORDER BY pos').all(); } finally { db.close(); }
}

test('positive control: grants, denials and checks are durable before results return', () => {
  const file = scratch(), time = {now: T0};
  const book = open(file, time);
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  // Already on disk via an independent connection when the caller holds the result.
  assert.deepEqual(shape(rows(file)), [['issue', 'granted', null]]);
  assert.equal(book.check({tenant: 'demo', feed: 'orders', marker: g.marker}).grant, g.grant);
  assert.throws(() => book.check({tenant: 'demo-b', feed: 'orders', marker: g.marker}), denied('tenant_mismatch'));
  // The denial was committed before the caller saw the error.
  assert.deepEqual(shape(rows(file)).at(-1), ['check', 'denied', 'tenant_mismatch']);
  assert.deepEqual(book.exportAudit().map(r => r.pos), [1, 2, 3]);
  book.close();
});

test('rotation pair is persisted adjacently in one commit and the prior marker is refused', () => {
  const file = scratch(), time = {now: T0};
  const book = open(file, time);
  const old = book.issue({tenant: 'demo', feed: 'support'});
  time.now += 5;
  const fresh = book.rotate({tenant: 'demo', feed: 'support', marker: old.marker});
  const r = rows(file);
  assert.deepEqual(shape(r), [['issue', 'granted', null], ['rotate', 'superseded', null], ['rotate', 'granted', null]]);
  assert.equal(r[1].grant_id, old.grant);
  assert.equal(r[2].grant_id, fresh.grant);
  assert.equal(r[1].at, r[2].at);
  assert.throws(() => book.check({tenant: 'demo', feed: 'support', marker: old.marker}), denied('superseded'));
  assert.throws(() => book.rotate({tenant: 'demo-b', feed: 'support', marker: fresh.marker}), denied('tenant_mismatch'));
  assert.throws(() => book.rotate({tenant: 'demo', feed: 'orders', marker: fresh.marker}), denied('feed_mismatch'));
  assert.deepEqual(shape(rows(file)).slice(3), [['check', 'denied', 'superseded'],
    ['rotate', 'denied', 'tenant_mismatch'], ['rotate', 'denied', 'feed_mismatch']]);
  book.close();
});

test('scope and expiry denials are persisted with only allowlisted scope', () => {
  const file = scratch(), time = {now: T0};
  const book = open(file, time);
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  assert.throws(() => book.issue({tenant: 'prod-secret', feed: 'orders'}), denied('invalid_request'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'billing', marker: g.marker}), denied('invalid_request'));
  assert.throws(() => book.check({tenant: 'demo', feed: 'support', marker: g.marker}), denied('feed_mismatch'));
  time.now = g.expiresAt - 1;
  assert.equal(book.check({tenant: 'demo', feed: 'orders', marker: g.marker}).grant, g.grant);
  time.now = g.expiresAt;
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('expired'));
  assert.throws(() => book.rotate({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('expired'));
  const r = rows(file);
  assert.deepEqual(shape(r), [['issue', 'granted', null], ['issue', 'denied', 'invalid_request'],
    ['check', 'denied', 'invalid_request'], ['check', 'denied', 'feed_mismatch'], ['check', 'allowed', null],
    ['check', 'denied', 'expired'], ['rotate', 'denied', 'expired']]);
  assert.equal(r[1].tenant, null);
  assert.equal(r[2].feed, null);
  assert.ok(!rawBytes(file).includes('prod-secret') && !rawBytes(file).includes('billing'));
  book.close();
});

test('restart preserves the audit but restores no active marker', () => {
  const file = scratch(), time = {now: T0};
  const first = open(file, time);
  const a = first.issue({tenant: 'demo', feed: 'orders'});
  time.now += 1;
  const b = first.rotate({tenant: 'demo', feed: 'orders', marker: a.marker});
  const c = first.issue({tenant: 'demo-b', feed: 'support'});
  assert.throws(() => first.check({tenant: 'demo', feed: 'orders', marker: a.marker}), denied('superseded'));
  const before = first.exportAudit();
  first.close();

  time.now += 1;
  const second = open(file, time);
  assert.deepEqual(second.exportAudit(), before);
  // No marker or grant from the prior process is honoured after restart.
  for (const g of [a, b, c]) {
    assert.throws(() => second.check({tenant: g.tenant, feed: g.feed, marker: g.marker}), denied('unknown_marker'));
    assert.throws(() => second.rotate({tenant: g.tenant, feed: g.feed, marker: g.marker}), denied('unknown_marker'));
    assert.throws(() => second.revoke({tenant: g.tenant, feed: g.feed, grant: g.grant}), denied('invalid_request'));
  }
  // The scope is free again, so the new process can issue a fresh grant.
  const d = second.issue({tenant: 'demo', feed: 'orders'});
  assert.equal(second.check({tenant: 'demo', feed: 'orders', marker: d.marker}).grant, d.grant);
  const after = second.exportAudit();
  assert.deepEqual(after.slice(0, before.length), before);
  assert.deepEqual(after.map(r => r.pos), after.map((_, i) => i + 1));
  assert.equal(new Set(after.map(r => r.session)).size, 2);
  assert.equal(after[before.length].seq, 1);
  second.close();
  // A third restart still validates the two-session history.
  const third = open(file, time);
  assert.equal(third.exportAudit().length, after.length);
  third.close();
});

test('storage holds no inert markers, marker namespaces or caller text', () => {
  const file = scratch(), time = {now: T0};
  const book = open(file, time);
  const issued = [];
  issued.push(book.issue({tenant: 'demo', feed: 'orders'}));
  issued.push(book.rotate({tenant: 'demo', feed: 'orders', marker: issued[0].marker}));
  issued.push(book.issue({tenant: 'demo-b', feed: 'support'}));
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: 'INERT-DEMO-caller-text'}), denied('unknown_marker'));
  book.close();
  const raw = rawBytes(file);
  assert.ok(!raw.includes('INERT-DEMO'));
  for (const g of issued) {
    assert.ok(!raw.includes(g.marker));
    assert.ok(!raw.includes(g.marker.slice(-36)), 'marker namespace leaked');
  }
  const cols = Object.keys(rows(file)[0]);
  assert.deepEqual(cols, ['pos', 'session', 'seq', 'at', 'action', 'outcome', 'code', 'tenant', 'feed', 'grant_id']);
});

test('a failed commit rolls back the whole rotation pair, withholds the result and halts', () => {
  const file = scratch(), time = {now: T0};
  open(file, time).close();
  // Fault injected from an independent connection: reject the second row of a rotation.
  const ops = new DatabaseSync(file);
  ops.exec(`CREATE TRIGGER fault BEFORE INSERT ON grant_audit
    WHEN NEW.action = 'rotate' AND NEW.outcome = 'granted' BEGIN SELECT RAISE(ABORT, 'fault'); END`);
  const book = open(file, time);
  const g = book.issue({tenant: 'demo', feed: 'orders'});
  let returned;
  assert.throws(() => { returned = book.rotate({tenant: 'demo', feed: 'orders', marker: g.marker}); }, storage('write_failed'));
  assert.equal(returned, undefined);
  // Neither half of the rotation pair reached storage.
  assert.deepEqual(shape(rows(file)), [['issue', 'granted', null]]);
  assert.equal(book.halted(), 'write_failed');
  // Fail closed: every later operation, reads included, is refused without a retry write.
  ops.exec('DROP TRIGGER fault');
  ops.close();
  assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), storage('write_failed'));
  assert.throws(() => book.issue({tenant: 'demo-b', feed: 'orders'}), storage('write_failed'));
  assert.throws(() => book.exportAudit(), storage('write_failed'));
  assert.equal(rows(file).length, 1);
  book.close();
  // After restart the history is consistent and the withheld marker never existed.
  const next = open(file, time);
  assert.deepEqual(shape(next.exportAudit()), [['issue', 'granted', null]]);
  assert.throws(() => next.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('unknown_marker'));
  next.close();
});

test('a locked database fails a denial closed instead of surfacing it unaudited', () => {
  const file = scratch(), time = {now: T0};
  const book = open(file, time);
  const lock = new DatabaseSync(file);
  lock.exec('BEGIN EXCLUSIVE');
  // The caller gets the storage failure, not the GrantDenied it would otherwise see.
  assert.throws(() => book.issue({tenant: 'nope', feed: 'orders'}), storage('write_failed'));
  lock.exec('ROLLBACK');
  lock.close();
  assert.equal(rows(file).length, 0);
  assert.throws(() => book.issue({tenant: 'demo', feed: 'orders'}), storage('write_failed'));
  book.close();
});

test('an unusable storage path is refused at open', () => {
  const dir = path.dirname(scratch());
  assert.throws(() => open(path.join(dir, 'missing', 'audit.db'), {now: T0}), storage('open_failed'));
  assert.throws(() => createAuditedGrantBook({clock: () => T0, ttlMs: 1}), /Invalid grant audit configuration/);
});

test('malformed history is rejected at open', () => {
  const seed = () => {
    const file = scratch(), time = {now: T0};
    const book = open(file, time);
    const g = book.issue({tenant: 'demo', feed: 'orders'});
    time.now += 1;
    book.rotate({tenant: 'demo', feed: 'orders', marker: g.marker});
    assert.throws(() => book.check({tenant: 'demo', feed: 'orders', marker: g.marker}), denied('superseded'));
    book.close();
    return file;
  };
  const tamper = (sql, why) => {
    const file = seed();
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
    assert.throws(() => open(file, {now: T0 + 10}), storage('malformed_history:' + why), sql);
  };
  tamper("UPDATE grant_audit SET code = 'INERT-DEMO-000001' WHERE pos = 4", 'row');
  tamper("UPDATE grant_audit SET tenant = 'prod' WHERE pos = 1", 'row');
  tamper("UPDATE grant_audit SET outcome = 'allowed' WHERE pos = 1", 'row');
  tamper("UPDATE grant_audit SET grant_id = 'INERT-DEMO-000001' WHERE pos = 1", 'row');
  tamper("UPDATE grant_audit SET code = 'expired' WHERE pos = 1", 'row');
  tamper('DELETE FROM grant_audit WHERE pos = 2', 'position');
  tamper('DELETE FROM grant_audit WHERE pos = 3; DELETE FROM grant_audit WHERE pos = 4', 'rotation');
  tamper('UPDATE grant_audit SET seq = 9 WHERE pos = 4', 'sequence');
  tamper("UPDATE grant_audit SET session = '00000000-0000-4000-8000-000000000000' WHERE pos = 4", 'sequence');
  tamper('UPDATE grant_audit SET at = 1 WHERE pos = 4', 'time');
  tamper('UPDATE grant_audit SET at = at + 1 WHERE pos = 3', 'rotation');
  tamper("UPDATE grant_audit SET tenant = 'demo-b' WHERE pos = 3", 'rotation');
  tamper("INSERT INTO grant_audit SELECT 5, session, 5, at, action, outcome, code, tenant, feed, grant_id FROM grant_audit WHERE pos = 2", 'rotation');
  tamper('ALTER TABLE grant_audit ADD COLUMN marker TEXT', 'schema');
  // Interleaved sessions: a fresh session row followed by a return to the first session.
  tamper(`UPDATE grant_audit SET session = '00000000-0000-4000-8000-000000000000', seq = 1 WHERE pos = 4;
    INSERT INTO grant_audit SELECT 5, session, 5, at, 'check', 'denied', 'unknown_marker', NULL, NULL, NULL
    FROM grant_audit WHERE pos = 3`, 'session');
  // A non-database file is refused, not overwritten.
  const junk = scratch();
  fs.writeFileSync(junk, 'not a database '.repeat(100));
  assert.throws(() => open(junk, {now: T0}), storage('open_failed'));
  assert.equal(fs.readFileSync(junk, 'utf8'), 'not a database '.repeat(100));
});

test('a clock earlier than persisted history halts the restarted book with an audited denial', () => {
  const file = scratch(), time = {now: T0};
  const first = open(file, time);
  first.issue({tenant: 'demo', feed: 'orders'});
  first.close();
  time.now = T0 - 1;
  const second = open(file, time);
  assert.throws(() => second.issue({tenant: 'demo', feed: 'orders'}), denied('clock_invalid'));
  time.now = T0 + 5;
  assert.throws(() => second.issue({tenant: 'demo', feed: 'orders'}), denied('clock_invalid'));
  assert.equal(second.halted(), 'clock_invalid');
  assert.deepEqual(shape(second.exportAudit()), [['issue', 'granted', null],
    ['issue', 'denied', 'clock_invalid'], ['issue', 'denied', 'clock_invalid']]);
  second.close();
  // The halted session's null-time denials still form a valid history.
  open(file, time).close();
});

for (const op of ['exportAudit','issue']) test('external history edits halt live ' + op, () => {
  const file = scratch(), book = open(file, {now:T0});
  try {
    book.issue({tenant:'demo',feed:'orders'});
    const other = new DatabaseSync(file);
    try { other.exec("UPDATE grant_audit SET tenant='INERT-DEMO-INVALID'"); } finally { other.close(); }
    assert.throws(() => book[op]({tenant:'demo',feed:'support'}), AuditStorageError);
    assert.throws(() => book.exportAudit(), AuditStorageError);
    assert.equal(rows(file).length,1);
  } finally { book.close(); }
});

test('reopen detects plausible edits, missing tail and appended denials', () => {
  for (const sql of [
    "UPDATE grant_audit SET tenant='demo-b' WHERE pos=1",
    "DELETE FROM grant_audit WHERE pos=2",
    "INSERT INTO grant_audit SELECT 3,session,3,at,'check','denied','unknown_marker',tenant,feed,NULL FROM grant_audit WHERE pos=2"
  ]) {
    const file = scratch(), time = {now:T0}, book = open(file,time);
    const scope = {tenant:'demo',feed:'orders'};
    const {marker} = book.issue(scope);
    book.check({...scope,marker});
    book.close();
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
    assert.throws(() => open(file,time),storage('malformed_history:checkpoint'),sql);
  }
});
