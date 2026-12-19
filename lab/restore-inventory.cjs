'use strict';
// Read-only restore inventory. Compares a fenced ReviewQueue recovery copy
// (the ledger) with the surviving ConditionalDesk file (the receiver), both
// synthetic offline SQLite files for the demo tenant. inventory() takes two file paths and
// nothing else: no credentials, no environment, no network.
//
// It reports aggregate counts and explicit holds only. It never authorizes a
// release, never resumes dispatch and never writes to either file. Invalid
// input is refused with a fixed reason code, never a raw error message.
const fs = require('node:fs');
const {DatabaseSync} = require('node:sqlite');
const {isDeepStrictEqual} = require('node:util');
const {digest} = require('../integrations/http/pair.cjs');

const LIMIT = 10000;
const STATES = new Set(['PROPOSED','BLOCKED','QUEUED','DISPATCHING','UNKNOWN','VERIFIED']);
const UNSENT = new Set(['PROPOSED','BLOCKED']);
const receiptFormat = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/;
const HOLDS = {
  receiverOnlyMissingFromBackup: 'HOLD_RECEIVER_ONLY_MISSING_FROM_BACKUP',
  ledgerOnly: 'HOLD_LEDGER_ONLY_NO_RECEIVER_TICKET',
  payloadMismatch: 'HOLD_PAYLOAD_MISMATCH',
  receiptMismatch: 'HOLD_RECEIPT_MISMATCH',
  receiptUnconfirmed: 'HOLD_RECEIPT_UNCONFIRMED',
  disputed: 'HOLD_DISPUTED_RECEIPT',
};
const FIXED = Object.freeze({release: 'NOT_AUTHORIZED', writes: 'NONE'});

class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
function check(ok, code) { if (!ok) throw new Refusal(code); }

function plainJson(text, code) {
  check(typeof text === 'string' && text.length <= 65536, code);
  let value;
  try { value = JSON.parse(text); } catch { throw new Refusal(code); }
  check(value && typeof value === 'object' && !Array.isArray(value), code);
  return value;
}

function validPayload(key, payload, code) {
  check(payload && typeof payload === 'object' && !Array.isArray(payload), code);
  check(payload.tenant === 'demo', 'NON_DEMO_TENANT');
  check(payload.kind === 'internal_review', code);
  check([payload.incident, payload.customer].every(v =>
    typeof v === 'string' && v.trim() && !v.includes('/')), code);
  check(key === ['demo', payload.incident, 'internal_review', payload.customer].join('/'), code);
}

function validKey(key, code) {
  check(typeof key === 'string' && key.length > 0 && key.length <= 250 &&
    !key.includes('\0') && key.isWellFormed(), code);
}

function inputFiles(input, expected = ['ledger', 'receiver']) {
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.getPrototypeOf(input) === Object.prototype, 'INVALID_ARGUMENTS');
  const names = Reflect.ownKeys(input).sort();
  check(isDeepStrictEqual(names, [...expected].sort()), 'INVALID_ARGUMENTS');
  const files = {};
  const ids = [];
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(input, name);
    check(descriptor && Object.hasOwn(descriptor, 'value'), 'INVALID_ARGUMENTS');
    const file = descriptor.value;
    check(typeof file === 'string' && file.length > 0 && file.length < 4096 &&
      !file.includes('\0') && !/^[a-z]+:/i.test(file), 'INVALID_ARGUMENTS');
    let stat;
    try { stat = fs.lstatSync(file, {bigint:true}); } catch { throw new Refusal('FILE_UNAVAILABLE'); }
    check(stat.isFile() && stat.size > 0, 'FILE_UNAVAILABLE');
    files[name] = fs.realpathSync(file);
    ids.push([stat.dev, stat.ino]);
  }
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) check(!isDeepStrictEqual(ids[i], ids[j]), 'SAME_FILE');
  return files;
}

function open(file, code) {
  let db;
  try {
    db = new DatabaseSync(file, {readOnly: true, timeout: 1000});
    db.exec('PRAGMA query_only=ON');
    db.exec('PRAGMA trusted_schema=OFF; BEGIN');
    // Forces the header to be read so a non-database file is refused here.
    db.prepare('SELECT count(*) AS n FROM sqlite_schema').get();
  } catch {
    try { db?.close(); } catch {}
    throw new Refusal(code);
  }
  return db;
}

function tables(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
}

function readLedger(db) {
  const have = tables(db);
  check(['actions', 'receipt_disputes'].every(t => have.has(t)), 'LEDGER_SCHEMA');
  // Only a fenced recovery copy may be inventoried. An unfenced file could be
  // the live queue, which this tool must never be pointed at.
  check(have.has('recovery_hold'), 'UNFENCED_LEDGER');
  check(db.prepare('SELECT count(*) AS n FROM recovery_hold WHERE id=1').get().n === 1, 'UNFENCED_LEDGER');
  check(db.prepare('SELECT count(*) AS n FROM actions').get().n <= LIMIT, 'TOO_LARGE');
  const actions = new Map();
  for (const row of db.prepare('SELECT key, proposal, state, receipt FROM actions').all()) {
    validKey(row.key, 'LEDGER_ROW');
    check(STATES.has(row.state), 'LEDGER_ROW');
    check(row.receipt === null || (typeof row.receipt === 'string' && receiptFormat.test(row.receipt)), 'LEDGER_ROW');
    check((row.state === 'VERIFIED') === (row.receipt !== null), 'LEDGER_ROW');
    const p = plainJson(row.proposal, 'LEDGER_ROW');
    check(p.key === row.key, 'LEDGER_ROW');
    validPayload(row.key, p.payload, 'LEDGER_ROW');
    check(typeof p.token === 'string' &&
      digest({key: p.key, payload: p.payload, evidence: p.evidence}) === p.token, 'LEDGER_INTEGRITY');
    check(!actions.has(row.key), 'LEDGER_ROW');
    actions.set(row.key, {payload: p.payload, state: row.state, receipt: row.receipt});
  }
  const receipts = [...actions.values()].map(a => a.receipt).filter(Boolean);
  check(new Set(receipts).size === receipts.length, 'LEDGER_ROW');
  const disputed = new Set();
  check(db.prepare('SELECT count(*) AS n FROM receipt_disputes').get().n <= LIMIT, 'TOO_LARGE');
  for (const d of db.prepare('SELECT holder, claimant FROM receipt_disputes').all()) {
    check(actions.has(d.holder) && actions.has(d.claimant) && d.holder !== d.claimant, 'LEDGER_ROW');
    disputed.add(d.holder).add(d.claimant);
  }
  return {actions, disputed};
}

function readReceiver(db) {
  check(tables(db).has('sandbox_tickets'), 'RECEIVER_SCHEMA');
  check(db.prepare('SELECT count(*) AS n FROM sandbox_tickets').get().n <= LIMIT, 'TOO_LARGE');
  const tickets = new Map();
  const ids = new Set();
  for (const row of db.prepare('SELECT id, action_key, body FROM sandbox_tickets').all()) {
    check(Number.isSafeInteger(row.id) && row.id > 0, 'RECEIVER_ROW');
    check(!ids.has(row.id), 'RECEIVER_ROW');
    ids.add(row.id);
    validKey(row.action_key, 'RECEIVER_ROW');
    check(!tickets.has(row.action_key), 'RECEIVER_ROW');
    const payload = plainJson(row.body, 'RECEIVER_ROW');
    validPayload(row.action_key, payload, 'RECEIVER_ROW');
    tickets.set(row.action_key, {payload, receipt: 'SD-' + row.id});
  }
  return tickets;
}

function compare({actions, disputed}, tickets) {
  const counts = {
    ledgerActions: actions.size, receiverTickets: tickets.size, keysCompared: 0,
    matched: 0, receiptUnconfirmed: 0, payloadMismatch: 0, receiptMismatch: 0,
    receiverOnlyMissingFromBackup: 0, ledgerOnly: 0, unsentLocal: 0, disputed: 0,
  };
  for (const key of new Set([...actions.keys(), ...tickets.keys()])) {
    counts.keysCompared++;
    const a = actions.get(key), t = tickets.get(key);
    // Categories are exclusive. A dispute outranks any apparent agreement.
    if (disputed.has(key)) counts.disputed++;
    else if (!a) counts.receiverOnlyMissingFromBackup++;
    else if (!t) counts[UNSENT.has(a.state) ? 'unsentLocal' : 'ledgerOnly']++;
    else if (!isDeepStrictEqual(a.payload, t.payload)) counts.payloadMismatch++;
    else if (a.receipt === null) counts.receiptUnconfirmed++;
    else if (a.receipt !== t.receipt) counts.receiptMismatch++;
    else counts.matched++;
  }
  return counts;
}

function inventory(input) {
  let ledgerDb, receiverDb;
  try {
    const files = inputFiles(input);
    ledgerDb = open(files.ledger, 'LEDGER_UNREADABLE');
    receiverDb = open(files.receiver, 'RECEIVER_UNREADABLE');
    let ledger, tickets;
    try { ledger = readLedger(ledgerDb); } catch (e) {
      throw e instanceof Refusal ? e : new Refusal('LEDGER_UNREADABLE');
    }
    try { tickets = readReceiver(receiverDb); } catch (e) {
      throw e instanceof Refusal ? e : new Refusal('RECEIVER_UNREADABLE');
    }
    const counts = compare(ledger, tickets);
    const holds = Object.keys(HOLDS).filter(k => counts[k] > 0).map(k => HOLDS[k]).sort();
    return {status: holds.length ? 'HOLD' : 'NO_DISCREPANCY', counts, holds, ...FIXED};
  } catch (error) {
    // Raw messages may echo paths, keys or payloads. Only fixed codes leave.
    const code = error instanceof Refusal ? error.code : 'INVALID_INPUT';
    return {status: 'REFUSED', counts: null, holds: ['REFUSED_' + code], ...FIXED};
  } finally {
    try { ledgerDb?.close(); } catch {}
    try { receiverDb?.close(); } catch {}
  }
}

// Read-only reconstruction check. Extends the restore inventory with a third,
// independent input: a sealed pre-loss capture of synthetic proposals for the
// demo tenant. For every receiver ticket missing from the fenced backup it
// reports whether that capture holds exactly one intact proposal matching the
// ticket (a reconstruction candidate), or conflicting, duplicate or absent
// evidence. All three inputs are offline SQLite files opened read-only.
//
// A candidate is only a candidate. This never recreates an action, review or
// permission, never authorizes a release, never sends and never writes. Output
// is aggregate counts and fixed hold codes; invalid input is refused with a
// fixed reason code, never a raw error message.
const RECONSTRUCTION_HOLDS = {
  exactCandidates: 'HOLD_RECONSTRUCTION_CANDIDATE_REVIEW',
  conflicting: 'HOLD_EVIDENCE_CONFLICT',
  duplicate: 'HOLD_EVIDENCE_DUPLICATE',
  absent: 'HOLD_EVIDENCE_ABSENT',
  evidenceLedgerConflict: 'HOLD_EVIDENCE_DISAGREES_WITH_BACKUP',
};
const OUTPUT = Object.freeze({...FIXED, permissions: 'NOT_RECREATED', actionsCreated: 0});

function utc(value) {
  const t = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString() === value ? t : null;
}

// The capture must be sealed before the loss and must not itself be a queue or
// a desk. A copy of either would not be independent evidence.
function readEvidence(db, cutoff) {
  const have = tables(db);
  check(have.has('proposal_evidence'), 'EVIDENCE_SCHEMA');
  check([...have].every(t => ['proposal_evidence', 'evidence_seal', 'sqlite_sequence'].includes(t)),
    'EVIDENCE_NOT_INDEPENDENT');
  check(have.has('evidence_seal'), 'EVIDENCE_UNSEALED');
  const seals = db.prepare('SELECT id, sealed_at FROM evidence_seal LIMIT 2').all();
  check(seals.length === 1 && seals[0].id === 1, 'EVIDENCE_UNSEALED');
  const sealedAt = utc(seals[0].sealed_at);
  check(sealedAt !== null, 'EVIDENCE_UNSEALED');
  check(sealedAt < cutoff, 'EVIDENCE_CUTOFF');
  check(db.prepare('SELECT count(*) AS n FROM proposal_evidence').get().n <= LIMIT, 'TOO_LARGE');
  const byKey = new Map();
  const seqs = new Set();
  let rows = 0;
  for (const row of db.prepare('SELECT seq, key, proposal, captured_at FROM proposal_evidence').all()) {
    check(Number.isSafeInteger(row.seq) && row.seq > 0 && !seqs.has(row.seq), 'EVIDENCE_ROW');
    seqs.add(row.seq);
    validKey(row.key, 'EVIDENCE_ROW');
    const at = utc(row.captured_at);
    // Pre-loss only: a record captured after the seal cannot vouch for anything.
    check(at !== null && at <= sealedAt, 'EVIDENCE_ROW');
    const p = plainJson(row.proposal, 'EVIDENCE_ROW');
    check(p.key === row.key, 'EVIDENCE_ROW');
    validPayload(row.key, p.payload, 'EVIDENCE_ROW');
    // A broken token is kept and classified as conflicting, never trusted.
    const intact = typeof p.token === 'string' &&
      digest({key: p.key, payload: p.payload, evidence: p.evidence}) === p.token;
    rows++;
    if (!byKey.has(row.key)) byKey.set(row.key, []);
    byKey.get(row.key).push({payload: p.payload, intact});
  }
  return {byKey, rows};
}

function classify(list, payload) {
  if (!list) return 'absent';
  if (list.length > 1) return 'duplicate';
  const [only] = list;
  return only.intact && isDeepStrictEqual(only.payload, payload) ? 'exactCandidates' : 'conflicting';
}

function reconstruct({actions, disputed}, tickets, {byKey, rows}) {
  const r = {evidenceRows: rows, evidenceKeys: byKey.size, missing: 0, exactCandidates: 0,
    conflicting: 0, duplicate: 0, absent: 0, evidenceLedgerAgree: 0, evidenceLedgerConflict: 0,
    evidenceOnly: 0};
  for (const [key, ticket] of tickets) {
    if (actions.has(key) || disputed.has(key)) continue;
    r.missing++;
    r[classify(byKey.get(key), ticket.payload)]++;
  }
  // Evidence that disagrees with the surviving backup discredits the capture.
  for (const [key, list] of byKey) {
    const a = actions.get(key);
    if (!a) { if (!tickets.has(key)) r.evidenceOnly++; continue; }
    if (classify(list, a.payload) === 'exactCandidates') r.evidenceLedgerAgree++;
    else r.evidenceLedgerConflict++;
  }
  return r;
}

// Caller supplies the incident time independently. File contents alone cannot
// establish provenance. Even matching candidates remain on hold.
function reconstructionCheck(input, lossAt) {
  let ledgerDb, receiverDb, evidenceDb;
  try {
    const cutoff = utc(lossAt);
    check(cutoff !== null, 'EVIDENCE_CUTOFF');
    const files = inputFiles(input, ['evidence', 'ledger', 'receiver']);
    ledgerDb = open(files.ledger, 'LEDGER_UNREADABLE');
    receiverDb = open(files.receiver, 'RECEIVER_UNREADABLE');
    evidenceDb = open(files.evidence, 'EVIDENCE_UNREADABLE');
    const read = (fn, db, code) => {
      try { return fn(db); } catch (e) { throw e instanceof Refusal ? e : new Refusal(code); }
    };
    const ledger = read(readLedger, ledgerDb, 'LEDGER_UNREADABLE');
    const tickets = read(readReceiver, receiverDb, 'RECEIVER_UNREADABLE');
    const evidence = read(db => readEvidence(db, cutoff), evidenceDb, 'EVIDENCE_UNREADABLE');
    const counts = compare(ledger, tickets);
    const reconstruction = reconstruct(ledger, tickets, evidence);
    const holds = [
      ...Object.keys(HOLDS).filter(k => counts[k] > 0).map(k => HOLDS[k]),
      ...Object.keys(RECONSTRUCTION_HOLDS).filter(k => reconstruction[k] > 0)
        .map(k => RECONSTRUCTION_HOLDS[k]),
    ].sort();
    return {status: holds.length ? 'HOLD' : 'NO_DISCREPANCY', counts, reconstruction, holds, ...OUTPUT};
  } catch (error) {
    const code = error instanceof Refusal ? error.code : 'INVALID_INPUT';
    return {status: 'REFUSED', counts: null, reconstruction: null, holds: ['REFUSED_' + code], ...OUTPUT};
  } finally {
    for (const db of [ledgerDb, receiverDb, evidenceDb]) { try { db?.close(); } catch {} }
  }
}

module.exports = {inventory, HOLDS, reconstructionCheck};
