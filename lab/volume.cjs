'use strict';
// Standalone synthetic change-feed trial. No HTTP, actions, or model calls.
const {DatabaseSync} = require('node:sqlite');
const {createHash} = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {validId} = require('../integrations/feeds/read.cjs');

const PAGE = 5000;
const lookup = 'SELECT id, version, cents FROM volume_items WHERE id=?';
const positive = n => Number.isSafeInteger(n) && n > 0;

// Stable wire representation. One independent demo source per file.
// The source publishes this manifest separately from page delivery.
function manifest(sequence, rows) {
  if (!positive(sequence) || !Array.isArray(rows) || !rows.length || rows.length > PAGE)
    throw Error('Invalid sequence or page size');
  const seen = new Set();
  const hash = createHash('sha256').update('rkv-volume-v1/demo/' + sequence + '\n');
  for (const row of rows) {
    if (!row || Object.getPrototypeOf(row) !== Object.prototype ||
        !['tenant','id','version','cents'].every(k=>Object.hasOwn(row,k)) ||
        Object.keys(row).length!==4) throw Error('Unexpected change schema');
    const {tenant,id,version,cents} = row;
    if (tenant !== 'demo' || !validId(id) || seen.has(id) || !positive(version) ||
        !(cents === null || (Number.isSafeInteger(cents) && cents >= 0 && cents <= 1e10)))
      throw Error('Invalid or duplicate change');
    seen.add(id);
    hash.update(JSON.stringify([id, version, cents]) + '\n');
  }
  return {sequence, count:rows.length, digest:hash.digest('hex')};
}

class Projection {
  #db;
  constructor(filename) {
    this.#db = new DatabaseSync(filename,{timeout:5000});
    try {
      this.#db.exec(`
        PRAGMA trusted_schema=OFF;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS volume_items(
          id TEXT PRIMARY KEY, version INTEGER NOT NULL CHECK(version>0),
          cents INTEGER CHECK(cents BETWEEN 0 AND 10000000000)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS volume_pages(
          sequence INTEGER PRIMARY KEY CHECK(sequence>0),
          count INTEGER NOT NULL, digest TEXT NOT NULL
        ) STRICT;
      `);
    } catch (e) { this.#db.close(); throw e; }
  }
  close() { this.#db.close(); }
  checkpoint() {
    return this.#db.prepare('SELECT COALESCE(MAX(sequence),0) AS head FROM volume_pages').get().head;
  }
  get(id) {
    if (!validId(id)) throw Error('Invalid key');
    return this.#db.prepare(lookup).get(id);
  }
  plan() {
    return this.#db.prepare('EXPLAIN QUERY PLAN ' + lookup).all('K00000001').map(r=>r.detail);
  }
  apply(header, received) {
    // Capture primitive field values once before hashing and writing.
    const rows = Array.isArray(received) && received.length <= PAGE
      ? received.map(row=>({...row})) : null;
    const actual = manifest(header?.sequence,rows);
    if (actual.count !== header.count || actual.digest !== header.digest)
      throw Error('Incomplete or altered page');
    const {sequence,count,digest} = actual;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const head = this.checkpoint();
      let changes = 0;
      if (sequence <= head) {
        const old = this.#db.prepare('SELECT digest FROM volume_pages WHERE sequence=?').get(sequence);
        if (old?.digest !== digest) throw Error('Conflicting page replay');
      } else {
        if (sequence !== head + 1) throw Error('Missing prior page');
        const write = this.#db.prepare(`
          INSERT INTO volume_items(id,version,cents) VALUES (?,?,?)
          ON CONFLICT(id) DO UPDATE SET version=excluded.version,cents=excluded.cents
          WHERE excluded.version > volume_items.version
        `);
        const find = this.#db.prepare(lookup);
        for (const {id,version,cents} of rows) {
          if (write.run(id,version,cents).changes) { changes++; continue; }
          const old = find.get(id);
          if (old.version !== version || old.cents !== cents)
            throw Error('Stale or conflicting revision');
        }
        this.#db.prepare('INSERT INTO volume_pages VALUES (?,?,?)').run(sequence,count,digest);
      }
      this.#db.exec('COMMIT');
      return {checkpoint:Math.max(sequence,head), changes, replay:sequence<=head};
    } catch (e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  *ordered() {
    yield* this.#db.prepare('SELECT id,version,cents FROM volume_items ORDER BY id').iterate();
  }
}

const key = i => 'K' + String(i).padStart(8,'0');
const amount = i => (i*37) % 100003;
const change = (i,version,cents) => ({tenant:'demo', id:key(i), version, cents});

// Independent full reconstruction uses a closed form for every expected key.
// It never calls apply() or reads the delta log to decide what to expect.
function compareRebuild(db,n) {
  let i=0, deleted=0, activeCents=0;
  for (const r of db.ordered()) {
    const changed = i % 100 === 0;
    const expected = i % 200 === 0 ? null : (37*i % 100003) + (changed ? 100 : 0);
    assert.equal(r.id, 'K'+String(i).padStart(8,'0'));
    assert.equal(r.version, changed ? 2 : 1);
    assert.equal(r.cents, expected);
    if (r.cents === null) deleted++;
    else activeCents += r.cents;
    i++;
  }
  assert.equal(i,n);
  return {verifiedKeys:i,deleted,activeCents};
}

function trial(n) {
  if (![250,10000,100000,1000000].includes(n)) throw Error('Unknown trial size');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'rkv-volume-'));
  const file = path.join(dir,'trial.sqlite');
  const elapsed = t => +(performance.now()-t).toFixed(2);
  let db;
  try {
    db = new Projection(file);
    let sequence=0, last, edits=0;
    function load(step) {
      let page=[];
      function flush() {
        const header = manifest(++sequence,page);
        assert.equal(db.apply(header,page).changes,page.length);
        last={header,page};
        page=[];
      }
      for (let i=0;i<n;i+=step) {
        if (step===1) page.push(change(i,1,amount(i)));
        else page.push(change(i,2,edits++ % 2 === 0 ? null : amount(i)+100));
        if (page.length===PAGE) flush();
      }
      if (page.length) flush();
    }
    const t0=performance.now();
    load(1);
    const initialMs=elapsed(t0);
    const t1=performance.now();
    load(100);
    const deltaMs=elapsed(t1);
    db.close();
    db = new Projection(file);
    assert.equal(db.checkpoint(),sequence);
    const t2=performance.now();
    assert.deepEqual(db.apply(last.header,last.page),{checkpoint:sequence,changes:0,replay:true});
    const replayMs=elapsed(t2);
    const plan=db.plan();
    assert.match(plan.join(' '),/SEARCH volume_items USING PRIMARY KEY/);
    assert.equal(db.get(key(0)).cents,null);
    assert.equal(db.get(key(100)).cents,3800);
    const t3=performance.now();
    const parity=compareRebuild(db,n);
    return {n, edits, sequence, initialMs, deltaMs, replayMs, replayRows:last.page.length,
      parityMs:elapsed(t3), ...parity, plan, dbBytes:fs.statSync(file).size};
  } finally {
    db?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
if (require.main===module) {
  const sizes = [250,10000,100000];
  if (process.argv.includes('--million')) sizes.push(1000000);
  console.log(JSON.stringify({node:process.version, samples:sizes.map(trial)},null,2));
}
module.exports={manifest,Projection,trial};
