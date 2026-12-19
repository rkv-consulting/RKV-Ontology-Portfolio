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
        CREATE TABLE IF NOT EXISTS sandbox_tickets (
          id INTEGER PRIMARY KEY,
          action_key TEXT NOT NULL UNIQUE,
          body TEXT NOT NULL CHECK (
            json_valid(body) AND json_extract(body, '$.tenant') IS 'demo'
            AND json_extract(body, '$.kind') IS 'internal_review'
          )
        ) STRICT;
      `);
      this.#insert = this.#db.prepare(`
        INSERT INTO sandbox_tickets(action_key, body) VALUES (?, ?)
        ON CONFLICT(action_key) DO NOTHING
      `);
      this.#select = this.#db.prepare('SELECT id, body FROM sandbox_tickets WHERE action_key = ?');
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  create(key, payload) {
    validateKey(key);
    if (payload?.tenant !== 'demo') throw Error('Wrong tenant for sandbox desk');
    if (payload.kind !== 'internal_review') throw Error('Invalid ticket kind');
    const body = JSON.stringify(payload);
    if (!body || !isDeepStrictEqual(JSON.parse(body), payload))
      throw Error('Ticket payload must be plain JSON');

    // The unique key arbitrates simultaneous inserts across workers. A retry
    // can read the original ticket but cannot change its terms.
    this.#insert.run(key, body);
    const ticket = this.lookup(key);
    if (!ticket || !isDeepStrictEqual(ticket.payload, payload))
      throw Error('Ticket conflict: different payload for the same key');
    return ticket;
  }

  lookup(key) {
    validateKey(key);
    const row = this.#select.get(key);
    return row ? {id: 'SD-' + row.id, key, payload: JSON.parse(row.body)} : null;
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
    return super.create(key,payload);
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
