'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { apply } = require('./ledger.cjs');

const task = { customer: 'C000003', owner: 'Fulfillment lead', count: 2, exposure: 43000 };
const batch = { tenant: 'demo', incident: 'commerce-42', approved: true, tasks: [task] };
const first = { requested: 1, created: 1, existing: 0, verified: 1 };
const replay = { requested: 1, created: 0, existing: 1, verified: 1 };
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-ledger-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'review.sqlite');
}
function rows(file, sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).all().map(r => ({ ...r })); }
  finally { db.close(); }
}

test('identical replays and repeated input rows verify against one task per incident', t => {
  const file = fixture(t);
  assert.deepEqual(apply(file, batch), first);
  assert.deepEqual(apply(file, batch), replay);
  assert.deepEqual(apply(file, { ...batch, incident: 'commerce-43', tasks: [task, task] }),
    { requested: 2, created: 1, existing: 1, verified: 2 });
  assert.equal(rows(file, 'SELECT * FROM tasks').length, 2);
  assert.deepEqual(rows(file, 'SELECT requested,created,existing,verified FROM batches ORDER BY id'),
    [first, replay, { requested: 2, created: 1, existing: 1, verified: 2 }]);
});

test('late conflict rolls back earlier inserts and leaves no success log', t => {
  const file = fixture(t);
  const conflict = { ...task, exposure: 1 };
  assert.throws(() => apply(file, { ...batch, tasks: [task, conflict] }), /Conflicting/);
  assert.equal(fs.existsSync(file), false);
  apply(file, batch);
  const extra = { ...task, customer: 'C000004' };
  assert.throws(() => apply(file, { ...batch, tasks: [extra, conflict] }), /Conflicting/);
  assert.deepEqual(rows(file, 'SELECT customer,owner,count,exposure FROM tasks'), [task]);
  assert.equal(rows(file, 'SELECT * FROM batches').length, 1);
});

test('refuse implicit approval, unsafe values, other tenants and missing tasks', t => {
  const file = fixture(t);
  for (const approved of [false, 'true', 1, null, undefined]) {
    assert.throws(() => apply(file, { ...batch, approved }), /approval/);
  }
  for (const update of [{ tenant: 'prod' }, { incident: '../abc' }, { tasks: [] }, { tasks: {} }]) {
    assert.throws(() => apply(file, { ...batch, ...update }));
  }
  for (const bad of [{ customer: '' }, { customer: 'bad\n' }, { owner: ' ' }, { owner: 'x\ty' },
    { count: 0 }, { count: 3.1 }, { exposure: -1 }, { exposure: Number.MAX_SAFE_INTEGER + 1 },
    { count: Infinity }, { exposure: null }]) {
    assert.throws(() => apply(file, { ...batch, tasks: [{ ...task, ...bad }] }));
  }
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(apply(file, { ...batch, tasks: [{ ...task, exposure: 0, count: 1 }] }), first);
});

test('refuse unrelated files, databases and symbolic links without altering them', t => {
  const file = fixture(t);
  fs.writeFileSync(file, 'important');
  assert.throws(() => apply(file, batch));
  assert.equal(fs.readFileSync(file, 'utf8'), 'important');
  fs.unlinkSync(file);
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('unchanged')");
  db.close();
  const before = fs.readFileSync(file);
  assert.throws(() => apply(file, batch));
  assert.deepEqual(fs.readFileSync(file), before);
  fs.symlinkSync(file, file + '.sqlite');
  assert.throws(() => apply(file + '.sqlite', batch));
  assert.deepEqual(fs.readFileSync(file), before);
});

test('CLI requires separate approval and a fresh process sees the persisted task', t => {
  const file = fixture(t);
  const input = file + '.json';
  const execute = (...flags) => spawnSync(process.execPath,
    [path.join(__dirname, 'ledger.cjs'), file, input, ...flags], { encoding: 'utf8' });
  fs.writeFileSync(input, JSON.stringify(batch));
  assert.equal(execute('--approve').status, 1);
  const { approved, ...unsigned } = batch;
  fs.writeFileSync(input, JSON.stringify(unsigned));
  assert.equal(execute().status, 1);
  assert.equal(execute('--approve=false').status, 1);
  assert.equal(fs.existsSync(file), false);
  for (const expected of [first, replay]) {
    const result = execute('--approve');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected);
  }
});
