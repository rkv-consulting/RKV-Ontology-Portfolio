'use strict';
// Offline simulation. One file represents one shared shift. Only the fixture
// coordinator registers the roster and directed travel times; claims cannot
// supply or override that evidence. No booking or dispatch interfaces.
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');

const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(x);
const minute = x => Number.isSafeInteger(x) && x >= 0;
const hold = reason => ({decision:'HOLD', reason});
function validate(config) {
  if (config?.tenant !== 'demo' || !minute(config.revision ?? 0) || !minute(config.start) || !minute(config.end) ||
      config.end <= config.start || !Array.isArray(config.sites) || !Array.isArray(config.workers))
    throw Error('Invalid synthetic shift');
  const sites = new Set(), workers = new Set();
  for (const s of config.sites) {
    if (!id(s.siteId) || !id(s.owner) || sites.has(s.siteId) || !Array.isArray(s.resources) ||
        !s.resources.every(id) || new Set(s.resources).size !== s.resources.length)
      throw Error('Invalid or ambiguous site');
    sites.add(s.siteId);
  }
  for (const w of config.workers) {
    if (!id(w.id) || !sites.has(w.origin) || workers.has(w.id)) throw Error('Invalid or ambiguous worker');
    workers.add(w.id);
  }
}
function travel(config, from, to) {
  if (from === to) return 0;
  const matrix = config.travel;
  const row = matrix && Object.hasOwn(matrix, from) ? matrix[from] : null;
  const value = row && Object.hasOwn(row, to) ? row[to] : null;
  return minute(value) ? value : undefined;
}
class ShiftCapacity {
  #db;
  #config;
  constructor(file, config) {
    validate(config);
    this.#config = JSON.parse(JSON.stringify({...config,revision:config.revision ?? 0}));
    this.#db = new DatabaseSync(file, {timeout:5000});
    try {
      this.#db.exec(`
        PRAGMA trusted_schema=OFF;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS shift_roster (singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS simulated_assignments (
          siteId TEXT NOT NULL,visitId TEXT NOT NULL,worker TEXT NOT NULL,
          start INTEGER NOT NULL,end INTEGER NOT NULL,owner TEXT NOT NULL,
          PRIMARY KEY(siteId,visitId), CHECK(end>start)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS worker_calendar ON simulated_assignments(worker,start);`);
      this.#db.prepare('INSERT OR IGNORE INTO shift_roster VALUES(1,?)').run(JSON.stringify(this.#config));
      if (!this.#current()) throw Error('Roster differs from persisted shift');
    } catch(e) { this.#db.close(); throw e; }
  }
  #current() {
    return isDeepStrictEqual(this.#config, JSON.parse(this.#db.prepare('SELECT body FROM shift_roster WHERE singleton=1').get().body));
  }
  #transaction(run) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.#db.exec('COMMIT');
      return result;
    } catch(e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  #site(r) {
    return r?.tenant === 'demo' && (r.revision ?? 0) === this.#config.revision && this.#config.sites.find(s => s.siteId === r.siteId && s.owner === r.owner);
  }
  // Fixture-only supervisor reassignment. Stale connections cannot allocate.
  transfer(siteId, currentOwner, newOwner) {
    if (!id(newOwner)) throw Error('Invalid successor');
    const next = structuredClone(this.#config);
    const target = next.sites.find(s => s.siteId === siteId && s.owner === currentOwner);
    if (!target) throw Error('Wrong owner');
    target.owner = newOwner;
    // Returning to a former owner must never reactivate an earlier claim.
    next.revision++;
    validate(next);
    this.#transaction(() => {
      if (!this.#current()) throw Error('Stale roster');
      this.#db.prepare('UPDATE shift_roster SET body=? WHERE singleton=1').run(JSON.stringify(next));
    });
    this.#config = next;
    return next.revision;
  }
  claim(r) {
    return this.#transaction(() => {
      if (!this.#current()) return hold('STALE_ROSTER');
      const site = this.#site(r), cfg = this.#config;
      if (!site) return hold('SITE_OR_OWNER');
      const {siteId,visitId,worker,start,end,owner} = r;
      if (!id(visitId) || !id(worker) || !minute(start) || !minute(end) ||
          start < cfg.start || end > cfg.end || start >= end) return hold('INVALID_WINDOW_OR_ID');
      const person = cfg.workers.find(w => w.id === worker);
      if (!person || !site.resources.includes(worker)) return hold('NO_MEMBERSHIP');
      if (!id(site.skill) || !Array.isArray(person.skills) || !person.skills.includes(site.skill))
        return hold('NO_QUALIFICATION');
      const old = this.#db.prepare('SELECT * FROM simulated_assignments WHERE siteId=? AND visitId=?').get(siteId,visitId);
      if (old) {
        if (isDeepStrictEqual({...old},{siteId,visitId,worker,start,end,owner}))
          return {decision:'RESERVED',reason:'REPLAY',replayed:true};
        return hold('CHANGED_INTENT');
      }
      const prev = this.#db.prepare('SELECT siteId,end FROM simulated_assignments WHERE worker=? AND start<=? ORDER BY start DESC LIMIT 1').get(worker,start)
        ?? {siteId:person.origin,end:cfg.start};
      const next = this.#db.prepare('SELECT siteId,start FROM simulated_assignments WHERE worker=? AND start>? ORDER BY start LIMIT 1').get(worker,start);
      if (prev.end > start || (next && end > next.start)) return hold('OVERLAP');
      const inbound = travel(cfg,prev.siteId,siteId);
      const outbound = next ? travel(cfg,siteId,next.siteId) : 0;
      if (inbound === undefined || outbound === undefined) return hold('NO_TRAVEL_EVIDENCE');
      if (start-prev.end < inbound || (next && next.start-end < outbound)) return hold('TRAVEL_CONFLICT');
      this.#db.prepare('INSERT INTO simulated_assignments VALUES(?,?,?,?,?,?)').run(siteId,visitId,worker,start,end,owner);
      return {decision:'RESERVED',reason:'SIMULATED_ONLY',replayed:false};
    });
  }
  list(scope) {
    return this.#transaction(() => {
      if (!this.#current() || !this.#site(scope)) throw Error('Unknown site or stale owner');
      return this.#db.prepare('SELECT siteId,visitId,worker,start,end,owner AS assignedBy FROM simulated_assignments WHERE siteId=? ORDER BY start,visitId').all(scope.siteId).map(r => ({...r,owner:scope.owner}));
    });
  }
  close() { this.#db.close(); }
}
module.exports = {ShiftCapacity};
