'use strict';
// Accept an already verified pair. This store retains the decision inputs,
// not every raw upstream account or a second serialized copy of the orders.
const {isDeepStrictEqual}=require('node:util');
const {DatabaseSync} = require('node:sqlite');
const {digest} = require('../integrations/http/pair.cjs');

const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA trusted_schema=OFF;
  CREATE TABLE IF NOT EXISTS snapshots (
    tenant TEXT NOT NULL, version TEXT NOT NULL, pin TEXT NOT NULL,
    observed_ms INTEGER NOT NULL, valid_until_ms INTEGER NOT NULL,
    PRIMARY KEY (tenant, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS snapshot_accounts (
    tenant TEXT NOT NULL, version TEXT NOT NULL, customer TEXT NOT NULL,
    ticket INTEGER NOT NULL CHECK (ticket IN (0,1)), group_digest TEXT NOT NULL,
    PRIMARY KEY (tenant, version, customer),
    FOREIGN KEY (tenant, version) REFERENCES snapshots(tenant, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS snapshot_orders (
    tenant TEXT NOT NULL, version TEXT NOT NULL, id TEXT NOT NULL,
    position INTEGER NOT NULL, customer TEXT NOT NULL, resource TEXT NOT NULL,
    planned INTEGER NOT NULL, due INTEGER NOT NULL,
    amount INTEGER NOT NULL CHECK (amount BETWEEN 0 AND 10000000000),
    state TEXT NOT NULL CHECK (state IN ('open','cancelled','completed')),
    PRIMARY KEY (tenant, version, id),
    UNIQUE (tenant, version, position),
    FOREIGN KEY (tenant, version, customer)
      REFERENCES snapshot_accounts(tenant, version, customer)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS snapshot_customer_trace
    ON snapshot_orders(tenant, version, customer, position);
  CREATE TABLE IF NOT EXISTS snapshot_heads (
    tenant TEXT PRIMARY KEY, version TEXT NOT NULL,
    FOREIGN KEY (tenant, version) REFERENCES snapshots(tenant, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sync_rejections (
    reason TEXT PRIMARY KEY
      CHECK (reason IN ('ownership_conflict','malformed_feed','checksum_mismatch')),
    count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 1000000)
  ) STRICT;
`;
// Rejection evidence is an aggregate counter per fixed reason. It never holds
// payloads, error text, URLs or identifiers, and saturates at a fixed bound.
const REJECTION_REASONS=Object.freeze(['ownership_conflict','malformed_feed','checksum_mismatch']);
const REJECTION_CAP=1000000;

const selectRows = `
  SELECT o.tenant, o.id, o.customer, o.resource, o.planned, o.due, o.amount, o.state, a.ticket
  FROM snapshot_orders o JOIN snapshot_accounts a USING (tenant,version,customer)
  WHERE o.tenant=? AND o.version=?`;
function ensure(ok, reason) { if (!ok) throw Error(reason); }
function id(value) {
  ensure(typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/.test(value),'Invalid identifier');
  return value;
}
const {captures} = require('./captures.cjs');
function tenantOf(pin) {
  return id(Object.hasOwn(pin,'tenant') ? pin.tenant : 'demo');
}
// asOf records the original read, not a revision. Identical rereads never
// move it forward, change the version or extend the freshness window.
function versionOf({pin,rows,validUntil}) {
  return digest({pin,rows,validUntil});
}

class SnapshotStore {
  #db;
  constructor(filename) {
    this.#db=new DatabaseSync(filename,{timeout:5000});
    try { this.#db.exec(schema); }
    catch (error) { this.#db.close(); throw error; }
  }
  close() { this.#db.close(); }
  recordRejection(reason) {
    ensure(REJECTION_REASONS.includes(reason),'Unknown rejection reason');
    // Autocommit and separate from publication, so the trusted head never moves.
    this.#db.prepare(`INSERT INTO sync_rejections VALUES(?,1)
      ON CONFLICT(reason) DO UPDATE SET count=min(count+1,${REJECTION_CAP})`).run(reason);
  }
  rejections() {
    const out=Object.fromEntries(REJECTION_REASONS.map(r=>[r,0]));
    for(const {reason,count} of this.#db.prepare('SELECT reason,count FROM sync_rejections').all())
      out[reason]=count;
    return out;
  }
  current(tenant) {
    return this.#db.prepare('SELECT version FROM snapshot_heads WHERE tenant=?').get(id(tenant))?.version ?? null;
  }
  #metadata(tenant,version) {
    const m=this.#db.prepare('SELECT * FROM snapshots WHERE tenant=? AND version=?').get(id(tenant),version);
    ensure(m,'Unknown snapshot');
    const pin=JSON.parse(m.pin);
    const asOf=m.observed_ms, validUntil=m.valid_until_ms;
    ensure(tenantOf(pin)===tenant && Math.max(...captures(pin))<=asOf && asOf<=validUntil,
      'Invalid snapshot scope or times');
    return {pin,asOf,validUntil};
  }
  #rows(tenant,version,customer) {
    const query=selectRows+(customer===undefined?'':' AND o.customer=?')+' ORDER BY o.position';
    const args=customer===undefined?[tenant,version]:[tenant,version,customer];
    return this.#db.prepare(query).all(...args).map(r=>({...r,ticket:Boolean(r.ticket)}));
  }
  load(tenant,version) {
    const meta=this.#metadata(tenant,version);
    const pair={...meta,rows:this.#rows(tenant,version)};
    ensure(versionOf(pair)===version,'Snapshot integrity mismatch');
    return pair;
  }
  trace(tenant,version,customer) {
    this.#metadata(tenant,version);
    const account=this.#db.prepare(`SELECT group_digest FROM snapshot_accounts
      WHERE tenant=? AND version=? AND customer=?`).get(tenant,version,id(customer));
    if(!account) return [];
    const rows=this.#rows(tenant,version,customer);
    ensure(digest(rows)===account.group_digest,'Customer trace integrity mismatch');
    return rows;
  }

  #checkOrders(tenant,previous,rows,pin) {
    // The support join can change flags and row order, but not commitments.
    const prior=this.load(tenant,previous);
    const orders=items=>items.map(({ticket,...order})=>order)
      .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    ensure(prior.pin.time_origin===pin.time_origin && isDeepStrictEqual(orders(prior.rows),orders(rows)),
      'Changed commitment under unchanged orders');
  }

  #checkSupport(tenant,capture,groups) {
    // Only joined accounts are retained. A customer can disappear and return
    // while orders advance, so compare all observations at this support clock.
    const observed=this.#db.prepare(`
      SELECT DISTINCT customer,ticket FROM snapshot_accounts JOIN snapshots USING(tenant,version)
      WHERE tenant=? AND coalesce(json_extract(pin,'$.support.captured_at'),
                                  json_extract(pin,'$.captured_at'))=?`);
    for(const {customer,ticket} of observed.iterate(tenant,capture)) {
      const current=groups.get(customer);
      ensure(!current || current[0].ticket===Boolean(ticket),'Changed ticket under unchanged support');
    }
  }

  publish({rows,pin,asOf,validUntil}) {
    const tenant=tenantOf(pin);
    const times=captures(pin);
    ensure(Number.isSafeInteger(asOf) && Number.isSafeInteger(validUntil) &&
      Math.max(...times)<=asOf && asOf<=validUntil,'Invalid snapshot time window');
    ensure(Array.isArray(rows),'Expected snapshot rows');
    const groups=new Map();
    for(const r of rows) {
      ensure(r.tenant===tenant,'Snapshot tenant mismatch');
      id(r.id); id(r.customer); id(r.resource);
      ensure([r.planned,r.due,r.amount].every(Number.isSafeInteger) &&
        Math.abs(r.planned)<=1e9 && Math.abs(r.due)<=1e9,'Invalid snapshot numbers');
      const group=groups.get(r.customer) ?? [];
      ensure(typeof r.ticket==='boolean' && (!group.length || group[0].ticket===r.ticket),
        'Conflicting or invalid ticket state');
      group.push(r);
      groups.set(r.customer,group);
    }
    const version=versionOf({rows,pin,validUntil});
    // Serialize publication across writers. The visible pointer moves last,
    // once all rows have survived the SQL round trip in this transaction.
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const previous=this.current(tenant);
      if(previous!==version) {
        if(previous!==null) {
          const prior=this.#metadata(tenant,previous).pin;
          const old=captures(prior);
          ensure(times.every((time,i)=>time>=old[i]),'Stale snapshot rollback');
          ensure(times.some((time,i)=>time>old[i]),'Conflicting snapshot at same capture time');
          // Normalize legacy shared clocks without ignoring other manifest fields.
          for(const [i,feed] of ['orders','support'].entries()) {
            if(times[i]!==old[i]) continue;
            ensure(isDeepStrictEqual({...prior[feed],captured_at:old[i]},
              {...pin[feed],captured_at:times[i]}),'Conflicting manifest for unchanged feed');
            if(feed==='orders') this.#checkOrders(tenant,previous,rows,pin);
            else this.#checkSupport(tenant,new Date(times[i]).toISOString(),groups);
          }
        }
        this.#db.prepare('INSERT INTO snapshots VALUES(?,?,?,?,?)')
          .run(tenant,version,JSON.stringify(pin),asOf,validUntil);
        const account=this.#db.prepare('INSERT INTO snapshot_accounts VALUES(?,?,?,?,?)');
        for(const [customer,items] of groups)
          account.run(tenant,version,customer,Number(items[0].ticket),digest(items));
        const order=this.#db.prepare('INSERT INTO snapshot_orders VALUES(?,?,?,?,?,?,?,?,?,?)');
        rows.forEach((r,i)=>order.run(tenant,version,r.id,i,r.customer,r.resource,r.planned,r.due,r.amount,r.state));
      }
      this.load(tenant,version);
      if(previous!==version)
        this.#db.prepare(`INSERT INTO snapshot_heads VALUES(?,?)
          ON CONFLICT(tenant) DO UPDATE SET version=excluded.version`).run(tenant,version);
      this.#db.exec('COMMIT');
      return version;
    } catch(error) {
      // SQLite can end the transaction itself. Preserve the publication error.
      if(this.#db.isTransaction) {
        try { this.#db.exec('ROLLBACK'); }
        catch { try { this.#db.close(); } catch {} }
      }
      throw error;
    }
  }
}
module.exports={SnapshotStore};
