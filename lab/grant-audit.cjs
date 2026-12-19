'use strict';
// Durable audit for the synthetic, offline mock grant book (lab/mock-grants.cjs).
// Every operation's new redacted audit entries, denials and rotation pairs included,
// are committed in one SQLite transaction before the caller sees the result or error.
// Storage holds no markers and no grant state, so a restart keeps the audit history
// but never restores an active marker: grants issued before a restart are unknown.
const {DatabaseSync} = require('node:sqlite');
const {randomUUID, createHash} = require('node:crypto');
const {createGrantBook, GrantDenied, CODES, FEEDS, TENANTS} = require('./mock-grants.cjs');

const ACTIONS = Object.freeze(['issue', 'check', 'rotate', 'revoke']);
const OUTCOMES = Object.freeze(['granted', 'allowed', 'denied', 'superseded', 'revoked']);
const GRANT_ID = /^g[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLUMNS = Object.freeze(['pos', 'session', 'seq', 'at', 'action', 'outcome', 'code', 'tenant', 'feed', 'grant_id']);
// Outcomes each action may legitimately record.
const ALLOWED = Object.freeze({
  issue: ['granted', 'denied'], check: ['allowed', 'denied'],
  rotate: ['granted', 'denied', 'superseded'], revoke: ['revoked', 'denied'],
});
const SCHEMA = `CREATE TABLE IF NOT EXISTS grant_audit(
  pos INTEGER PRIMARY KEY CHECK(pos >= 1),
  session TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq >= 1),
  at INTEGER,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  code TEXT,
  tenant TEXT,
  feed TEXT,
  grant_id TEXT,
  UNIQUE(session, seq)) STRICT`;

class AuditStorageError extends Error {
  constructor(code) { super('Grant audit storage failed: ' + code); this.code = code; }
}

const nullOr = (v, ok) => v === null || ok(v);
// Validates one stored row in isolation; only fixed vocabularies and grant ids are accepted.
function validRow(r) {
  return Number.isSafeInteger(r.pos) && r.pos >= 1 && typeof r.session === 'string' && SESSION_ID.test(r.session) &&
    Number.isSafeInteger(r.seq) && r.seq >= 1 && nullOr(r.at, Number.isSafeInteger) &&
    ACTIONS.includes(r.action) && ALLOWED[r.action].includes(r.outcome) &&
    (r.outcome === 'denied' ? CODES.includes(r.code) : r.code === null) &&
    nullOr(r.tenant, t => TENANTS.includes(t)) && nullOr(r.feed, f => FEEDS.includes(f)) &&
    nullOr(r.grant_id, g => typeof g === 'string' && GRANT_ID.test(g)) &&
    (r.outcome === 'denied' || (r.grant_id !== null && r.tenant !== null && r.feed !== null && r.at !== null));
}

// Whole-history validation: contiguous positions, unbroken per-session sequences,
// sessions never interleave or reappear, time never goes backwards, and every
// rotation is an adjacent superseded/granted pair in the same scope and instant.
function validateHistory(rows) {
  const fail = why => { throw new AuditStorageError('malformed_history:' + why); };
  const seen = new Set();
  let session = null, floor = null;
  rows.forEach((r, i) => {
    if (!validRow(r)) fail('row');
    if (r.pos !== i + 1) fail('position');
    if (r.session !== session) {
      if (seen.has(r.session)) fail('session');
      seen.add(r.session); session = r.session;
      if (r.seq !== 1) fail('sequence');
    } else if (r.seq !== rows[i - 1].seq + 1) fail('sequence');
    if (r.at !== null) {
      if (floor !== null && r.at < floor) fail('time');
      floor = r.at;
    }
    const prev = rows[i - 1], next = rows[i + 1];
    if (r.outcome === 'superseded') {
      if (!next || next.session !== r.session || next.action !== 'rotate' || next.outcome !== 'granted' ||
          next.at !== r.at || next.tenant !== r.tenant || next.feed !== r.feed || next.grant_id === r.grant_id) fail('rotation');
    }
    if (r.action === 'rotate' && r.outcome === 'granted') {
      if (!prev || prev.session !== r.session || prev.outcome !== 'superseded') fail('rotation');
    }
  });
  return floor;
}

// Detect unintended edits across restarts. Anyone able to rewrite both tables
// can replace the checkpoint too. This is not an authenticated audit trail.
function extend(previous, values) {
  return createHash('sha256').update(previous).update(JSON.stringify(values)).digest('hex');
}

function openStore(file, timeoutMs) {
  let db;
  try {
    db = new DatabaseSync(file, {timeout: timeoutMs});
    db.exec('BEGIN IMMEDIATE');
    db.exec(SCHEMA);
    db.exec('CREATE TABLE IF NOT EXISTS audit_head(id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL) STRICT');
    const version = db.prepare('PRAGMA data_version').get().data_version;
    const cols = db.prepare('PRAGMA table_info(grant_audit)').all().map(c => c.name);
    if (cols.length !== COLUMNS.length || !cols.every((c, i) => c === COLUMNS[i])) throw new AuditStorageError('malformed_history:schema');
    const rows = db.prepare('SELECT * FROM grant_audit ORDER BY pos').all();
    const floor = validateHistory(rows);
    const digest = rows.reduce((d, row) => extend(d, COLUMNS.map(k => row[k])), '');
    const head = db.prepare('SELECT digest FROM audit_head WHERE id=1').get();
    if ((head?.digest ?? '') !== digest) throw new AuditStorageError('malformed_history:checkpoint');
    db.exec('COMMIT');
    return {db, rows, version, floor, digest};
  } catch (err) {
    try { db?.close(); } catch {}
    if (err instanceof AuditStorageError) throw err;
    throw new AuditStorageError('open_failed');
  }
}

// Same options as createGrantBook, plus `file`: a disposable SQLite path for synthetic runs.
function createAuditedGrantBook({file, timeoutMs = 0, clock, ...options} = {}) {
  if (typeof file !== 'string' || file.length === 0 || typeof clock !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw Error('Invalid grant audit configuration');
  const {db, rows, version, floor, digest: initialDigest} = openStore(file, timeoutMs);
  let digest = initialDigest;
  let persistedPos = rows.length, persistedSeq = 0, failed = null;
  const session = randomUUID();
  // A clock reading earlier than the persisted history is invalid and halts the book.
  const guarded = () => {
    const at = clock();
    if (Number.isSafeInteger(at) && floor !== null && at < floor) throw Error('clock precedes audit');
    return at;
  };
  let book;
  try { book = createGrantBook({...options, clock: guarded}); } catch (err) { db.close(); throw err; }
  const insert = db.prepare('INSERT INTO grant_audit VALUES(?,?,?,?,?,?,?,?,?,?)');

  // A book owns a single writer session. Any external commit requires a reopen.
  function checkVersion() {
    if (db.prepare('PRAGMA data_version').get().data_version !== version)
      throw new AuditStorageError('history_changed');
  }

  // Commits all unpersisted entries atomically; any failure rolls back and halts for good.
  function persist() {
    const fresh = book.exportAudit().slice(persistedSeq);
    if (fresh.length === 0) return;
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        checkVersion();
        let next = digest;
        fresh.forEach((e, i) => {
          const values = [persistedPos + i + 1, session, e.seq, e.at, e.action, e.outcome,
            e.code, e.tenant, e.feed, e.grant];
          insert.run(...values);
          next = extend(next, values);
        });
        db.prepare('INSERT OR REPLACE INTO audit_head VALUES(1,?)').run(next);
        db.exec('COMMIT');
        digest = next;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    } catch {
      failed = 'write_failed';
      throw new AuditStorageError(failed);
    }
    persistedPos += fresh.length; persistedSeq += fresh.length;
  }

  function run(op, request) {
    if (failed) throw new AuditStorageError(failed);
    let result, error = null;
    try { result = book[op](request); } catch (err) { error = err; }
    persist();
    if (error) throw error;
    return result;
  }

  return Object.freeze({
    issue: request => run('issue', request),
    check: request => run('check', request),
    rotate: request => run('rotate', request),
    revoke: request => run('revoke', request),
    // Durable history, read back from storage in commit order.
    exportAudit() {
      if (failed) throw new AuditStorageError(failed);
      try {
        const snapshot = Object.freeze(db.prepare('SELECT * FROM grant_audit ORDER BY pos').all()
          .map(r => Object.freeze({...r})));
        checkVersion();
        return snapshot;
      } catch {
        failed = 'read_failed';
        throw new AuditStorageError(failed);
      }
    },
    halted() { return failed || book.halted(); },
    close() { db.close(); },
  });
}

module.exports = {createAuditedGrantBook, AuditStorageError, GrantDenied, validateHistory};
