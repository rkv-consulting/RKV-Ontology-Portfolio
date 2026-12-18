'use strict';
// Local simulation only. No remote calls, customer messages or real-world actions.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const APP_ID = 0x524b5649; // RKVI
const VERSION = 2;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const schema = `
  PRAGMA application_id = ${APP_ID};
  PRAGMA user_version = ${VERSION};
  CREATE TABLE tasks (
    tenant TEXT NOT NULL CHECK (tenant = 'demo'),
    incident TEXT NOT NULL,
    customer TEXT NOT NULL,
    owner TEXT NOT NULL,
    count INTEGER NOT NULL CHECK (count > 0),
    exposure INTEGER NOT NULL CHECK (exposure >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant, incident, customer)
  ) STRICT;
  CREATE TABLE batches (
    id INTEGER PRIMARY KEY,
    approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    tenant TEXT NOT NULL CHECK (tenant = 'demo'),
    incident TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    requested INTEGER NOT NULL,
    created INTEGER NOT NULL,
    existing INTEGER NOT NULL,
    verified INTEGER NOT NULL,
    CHECK (requested = created + existing AND requested = verified)
  ) STRICT;
`;

function fields(value, names) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length
    && names.every(key => Object.hasOwn(value, key));
}

function check(payload) {
  if (!fields(payload, ['tenant', 'incident', 'approved', 'tasks']) ||
      payload.approved !== true || payload.tenant !== 'demo') {
    throw new Error('Expected a demo batch with explicit approval.');
  }
  if (typeof payload.incident !== 'string' || !identifier.test(payload.incident) ||
      !Array.isArray(payload.tasks) || !payload.tasks.length) {
    throw new Error('Expected an incident ID and a nonempty task list.');
  }
  for (const task of payload.tasks) {
    if (!fields(task, ['customer', 'owner', 'count', 'exposure']) ||
        typeof task.customer !== 'string' || !identifier.test(task.customer) ||
        typeof task.owner !== 'string' || !/^[ -~]{1,80}$/.test(task.owner) ||
        task.owner.trim() !== task.owner ||
        !Number.isSafeInteger(task.count) || task.count <= 0 ||
        !Number.isSafeInteger(task.exposure) || task.exposure < 0) {
      throw new Error('Invalid task. Check customer ID, owner, positive count and nonnegative integer cents.');
    }
  }
}

// Create exclusively or verify that the existing file is already our ledger.
// Reject unrelated files before SQLite could open/recover an unrelated journal.
function reserve(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
    return fs.fstatSync(fd);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular ledger file.');
  fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(72);
    if (fs.readSync(fd, header, 0, 72, 0) !== 72 ||
        header.toString('ascii', 0, 16) !== 'SQLite format 3\0' ||
        header.readUInt32BE(68) !== APP_ID || header.readUInt32BE(60) !== VERSION) {
      throw new Error('Existing file is not an RKV impact ledger of this version.');
    }
  } finally {
    fs.closeSync(fd);
  }
  return null;
}

function apply(file, payload, snapshot='standalone') {
  if (snapshot !== 'standalone' && !/^[a-f0-9]{64}$/.test(snapshot)) throw Error('Invalid snapshot');
  check(payload);
  if (typeof file !== 'string' || path.extname(file) !== '.sqlite') {
    throw new Error('Choose a local .sqlite file.');
  }
  file = path.resolve(file);
  const fresh = reserve(file);
  let db, committed = false;
  try {
    db = new DatabaseSync(file, { timeout: 5000 });
    db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE');
    if (fresh) db.exec(schema);
    if (db.prepare('PRAGMA application_id').get().application_id !== APP_ID ||
        db.prepare('PRAGMA user_version').get().user_version !== VERSION ||
        db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
          .all().map(row => row.name).join(',') !== 'batches,tasks') {
      throw new Error('Ledger ownership or schema check failed.');
    }

    const insert = db.prepare(`INSERT INTO tasks (tenant,incident,customer,owner,count,exposure)
      VALUES (?,?,?,?,?,?) ON CONFLICT (tenant,incident,customer) DO NOTHING`);
    const read = db.prepare('SELECT owner,count,exposure FROM tasks WHERE tenant=? AND incident=? AND customer=?');
    const { tenant, incident, tasks } = payload;
    const prior = db.prepare('SELECT snapshot FROM batches WHERE tenant=? AND incident=? LIMIT 1').get(tenant,incident);
    if (prior && prior.snapshot !== snapshot) {
      throw Error('Incident evidence changed. Reconcile existing tasks before proceeding.');
    }
    let created = 0, verified = 0;
    for (const { customer, owner, count, exposure } of tasks) {
      created += insert.run(tenant, incident, customer, owner, count, exposure).changes;
      const row = read.get(tenant, incident, customer);
      if (!row || row.owner !== owner || row.count !== count || row.exposure !== exposure) {
        throw new Error('Conflicting task for this incident and customer. Batch rolled back.');
      }
      verified++;
    }
    const requested = tasks.length, existing = requested - created;
    db.prepare(`INSERT INTO batches (tenant,incident,snapshot,requested,created,existing,verified)
                VALUES (?,?,?,?,?,?,?)`).run(tenant, incident, snapshot, requested, created, existing, verified);
    db.exec('COMMIT');
    committed = true;
    return { requested, created, existing, verified };
  } finally {
    // Closing SQLite rolls back any pending transaction, including on a failed replay.
    if (db) db.close();
    if (fresh && !committed) {
      const current = fs.lstatSync(file, { throwIfNoEntry: false });
      if (current && current.dev === fresh.dev && current.ino === fresh.ino) fs.unlinkSync(file);
    }
  }
}
module.exports = { apply };

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3 || args[2] !== '--approve') {
      throw new Error('Usage: node ledger.cjs FILE.sqlite payload.json --approve');
    }
    const payload = JSON.parse(fs.readFileSync(args[1], 'utf8'));
    if (!fields(payload, ['tenant', 'incident', 'tasks'])) {
      throw new Error('Input must have only tenant, incident and tasks. Supply approval through --approve.');
    }
    console.log(JSON.stringify(apply(args[0], { ...payload, approved: true }), null, 2));
  } catch (err) {
    console.error(err instanceof SyntaxError ? 'Invalid JSON input.' : err.message);
    process.exitCode = 1;
  }
}
