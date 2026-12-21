'use strict';
// A deliberately separate database simulates the receiving ticket system.
// Each successful insert commits here even if the caller never gets a response.
const {DatabaseSync} = require('node:sqlite');
const {isDeepStrictEqual} = require('node:util');

function validateKey(key) {
  if (typeof key !== 'string' || !key.trim() || key.includes('\0') || !key.isWellFormed())
    throw Error('Invalid ticket key');
}

class SandboxDesk {
  #db;
  #insert;
  #select;

  constructor(filename) {
    this.#db = new DatabaseSync(filename, {timeout: 5000});
    try {
      this.#db.exec(`
        PRAGMA trusted_schema=OFF;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS sandbox_tickets (
          id INTEGER PRIMARY KEY,
          action_key TEXT NOT NULL UNIQUE,
          snapshot_version TEXT,
          body TEXT NOT NULL CHECK (
            json_valid(body) AND json_extract(body, '$.tenant') IS 'demo'
            AND json_extract(body, '$.kind') IS 'internal_review'
          )
        ) STRICT;
      `);
      // Old tickets have no proven revision. Preserve the original row and never backfill.
      const columns=this.#db.prepare('PRAGMA table_info(sandbox_tickets)').all();
      if(!columns.some(c=>c.name==='snapshot_version'))
        this.#db.exec('ALTER TABLE sandbox_tickets ADD COLUMN snapshot_version TEXT');
      this.#insert = this.#db.prepare(`
        INSERT INTO sandbox_tickets(action_key, body, snapshot_version) VALUES (?, ?, ?)
        ON CONFLICT(action_key) DO NOTHING
      `);
      this.#select = this.#db.prepare('SELECT id, body, snapshot_version FROM sandbox_tickets WHERE action_key = ?');
      this.#db.exec('COMMIT');
    } catch (error) {
      if(this.#db.isTransaction) this.#db.exec('ROLLBACK');
      this.#db.close();
      throw error;
    }
  }

  create(key, payload, snapshotVersion=null) {
    validateKey(key);
    if (payload?.tenant !== 'demo') throw Error('Wrong tenant for sandbox desk');
    if (payload.kind !== 'internal_review') throw Error('Invalid ticket kind');
    const body = JSON.stringify(payload);
    if (!body || !isDeepStrictEqual(JSON.parse(body), payload))
      throw Error('Ticket payload must be plain JSON');

    // The unique key arbitrates simultaneous inserts across workers. A retry
    // can read the original ticket but cannot change its terms.
    this.#insert.run(key, body, snapshotVersion);
    const ticket = this.lookup(key);
    if (!ticket || (ticket.snapshotVersion??null)!==snapshotVersion || !isDeepStrictEqual(ticket.payload, payload))
      throw Error('Ticket conflict: different payload for the same key');
    return ticket;
  }

  lookup(key) {
    validateKey(key);
    const row = this.#select.get(key);
    return row ? {id: 'SD-' + row.id, key, ...(row.snapshot_version===null?{}:{snapshotVersion:row.snapshot_version}), payload: JSON.parse(row.body)} : null;
  }

  // The queue writes to its own database. Keep the receiver unchanged until
  // the local synchronous decision commits, including on a missing receipt.
  withStableReceipt(decide) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const value=decide();
      if(typeof value?.then==='function') throw Error('Synchronous receiver required');
      return value;
    } finally {
      this.#db.exec('ROLLBACK'); // release the read fence, never write to this desk here
    }
  }

  count() {
    return this.#db.prepare('SELECT count(*) AS n FROM sandbox_tickets').get().n;
  }

  close() {
    this.#db.close();
  }
}

module.exports = {SandboxDesk};

class ReceiverRefusal extends Error {}

// Freeze the wire values before any individual operation can commit.
// Authority is checked separately at the instant each item executes.
function prepareBatch(items) {
  if (!Array.isArray(items)) throw new TypeError('Expected receiver batch');
  const batch = JSON.parse(JSON.stringify(items));
  if (!isDeepStrictEqual(batch, items)) throw new TypeError('Expected plain JSON batch');
  const keys = new Set();
  for (const item of batch) {
    const {key, payload, version} = item ?? {};
    validateKey(key);
    if (keys.has(key) || typeof version !== 'string' || !version.trim() ||
        payload?.tenant !== 'demo' || payload.kind !== 'internal_review' ||
        ![payload.incident, payload.customer].every(v =>
          typeof v === 'string' && v.trim() && !v.includes('/')))
      throw new TypeError('Invalid or duplicate receiver operation');
    keys.add(key);
  }
  return batch;
}

// Synthetic receiver. The version check and insert run synchronously in the
// same JS turn. A lost reply is reconciled by lookup, never a second send.
class ConditionalDesk extends SandboxDesk {
  #current;
  constructor(file,current) {
    if(typeof current!=='function') throw Error('Expected receiver authority');
    super(file);
    this.#current=current;
  }
  create(key,payload,version) {
    if(typeof version!=='string'||!version || this.#current(key)!==version)
      throw new ReceiverRefusal('Assignment changed');
    if(key!==['demo',payload.incident,'internal_review',payload.customer].join('/'))
      throw new ReceiverRefusal('Wrong operation');
    return super.create(key,payload,payload.owner==='commerce-case-analyst'?version:null);
  }
  submit(items) {
    return prepareBatch(items).map(({key,payload,version})=>{
      try {return {key,status:'ACCEPTED',receipt:this.create(key,payload,version).id};}
      catch(error) {
        return {key,status:error instanceof ReceiverRefusal?'REJECTED':'UNKNOWN'};
      }
    });
  }
}
module.exports.ConditionalDesk=ConditionalDesk;
