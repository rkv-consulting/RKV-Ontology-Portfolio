'use strict';
// Read-only restore inventory. Compares a fenced ReviewQueue recovery copy
// (the ledger) with the surviving ConditionalDesk file (the receiver), both
// synthetic offline SQLite files for the demo tenant. Takes two file paths and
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

function inputFiles(input) {
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.getPrototypeOf(input) === Object.prototype, 'INVALID_ARGUMENTS');
  const names = Reflect.ownKeys(input).sort();
  check(isDeepStrictEqual(names, ['ledger', 'receiver']), 'INVALID_ARGUMENTS');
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
  check(!isDeepStrictEqual(ids[0], ids[1]), 'SAME_FILE');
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

module.exports = {inventory, HOLDS};
