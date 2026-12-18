'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const M = require('./core.js');
const lab = require('./lab.cjs');

function item(id, patch = {}) {
  return { tenant: 'demo', id, customer: 'C' + id, resource: 'R1', planned: 4,
    due: 6, amount: 10000, state: 'open', ticket: false, ...patch };
}
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function cli(...args) {
  return spawnSync(process.execPath, [path.join(__dirname, 'lab.cjs'), ...args], { encoding: 'utf8' });
}
const read = (folder, name) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));

test('only new deadline breaches count, including multiple items for a single customer', () => {
  const data = M.analyze([
    item('1', { resource: 'R2', state: 'completed' }),
    item('2', { state: 'completed' }), item('3', { state: 'cancelled' }),
    item('4', { due: 3 }), item('5', { due: 7 }), // Newly planned finish is exactly 7.
    item('6', { due: 4, amount: 9500 }),
    item('7', { customer: 'C6', amount: 500 }),
    item('8', { ticket: true, amount: 5000 })
  ], 3);
  const { impacted, ...counts } = data;
  assert.deepEqual(counts, { tenant: 'demo', resource: 'R1', delay: 3, total: 8,
    unrelated: 1, closed: 2, prelate: 1, safe: 1, affected: 3, exposure: 15000 });
  assert.deepEqual(impacted.map(g => [g.customer, g.count, g.exposure, g.ticket]),
    [['C6', 2, 10000, false], ['C8', 1, 5000, true]]);
  assert.deepEqual(impacted[0].items.map(x => [x.id, x.late]), [['6', 3], ['7', 1]]);
  const plan = M.plan(data, { hours: 3, risk: 50, recovery: 50, margin: 40, cost: 4, capacity: 2 });
  // $150 exposed. $75 expected loss. Recover $25 on C6, yielding $10 contribution less $4 cost.
  assert.deepEqual(plan, { atRisk: 7500, selected: [impacted[0]], selectedExposure: 10000,
    existing: 1, eligible: 1, cost: 400, contribution: 1000, saved: 2500, net: 600, remaining: 5000 });
  assert.throws(() => M.taskBatch(data, plan), /generated/);
});

test('capacity, stable ties, existing tickets, zero impact and exact break-even', () => {
  const d = M.analyze([item('A', { amount: 100000, ticket: true }), item('C'), item('B'),
    item('D', { amount: 5000 }), item('E', { amount: 4999 }), item('F', { amount: 0 })], 5);
  const p = { hours: 5, risk: 100, recovery: 100, margin: 100, cost: 50, capacity: 1 };
  const plan = M.plan(d, p);
  assert.equal(plan.eligible, 2);
  assert.equal(plan.existing, 1);
  assert.equal(plan.net, 5000);
  assert.deepEqual(plan.selected.map(g => g.customer), ['CB']);
  for (const patch of [{ capacity: 0 }, { margin: 0 }, { risk: 0 }, { recovery: 0 }]) {
    const result = M.plan(d, { ...p, ...patch });
    assert.deepEqual(result.selected, []);
    assert.equal(result.net, 0);
  }
  const clear = M.analyze([item('A', { due: 4 }), item('B', { due: 3 })], 0);
  assert.deepEqual(clear.impacted, []);
  assert.equal(clear.exposure, 0);
  assert.equal(M.plan(clear, { ...p, hours: 0 }).remaining, 0);
});

test('audited imports fail closed for duplicate IDs, mixed tenants, bad dollars and conflicting tickets', t => {
  const dir = sandbox(t);
  const cases = [
    [item('A'), item('A', { resource: 'R2' })],
    [item('A', { tenant: 'elsewhere' })],
    [item('A', { ticket: 0 })],
    [item('A'), item('B', { customer: 'CA', ticket: true })],
    [item('A', { state: 'unknown' })],
    [item('A', { due: 2.5 })],
    [item('A', { customer: '../bad' })],
    ...[-1, 100.12, '100', 10000000001].map(amount => [item('A', { amount })])
  ];
  cases.forEach((rows, i) => {
    const file = path.join(dir, 'raw.json'), out = path.join(dir, 'attempt-' + i);
    fs.writeFileSync(file, JSON.stringify({ tenant: 'demo', sector: 'service', resource: 'R1',
      assumptions: M.defaults('service'), rows }));
    assert.throws(() => lab.run(['audit', out, file]));
    assert.equal(fs.existsSync(path.join(out, 'summary.json')), false);
    assert.equal(fs.existsSync(path.join(out, 'tasks.json')), false);
  });
});

test('policy values are bounded, whole and consistent with the evaluated delay', () => {
  const p = M.defaults(), d = M.analyze([item('A')], 24);
  for (const patch of [{ margin: 101 }, { risk: -1 }, { recovery: 0.5 }, { cost: '12' },
    { capacity: -1 }, { capacity: 10001 }, { cost: 100001 }, { hours: 337 }, { margin: NaN }]) {
    assert.throws(() => M.plan(d, { ...p, ...patch }), /Invalid/);
  }
  assert.throws(() => M.plan(d, { ...p, hours: 48 }), /delay/);
  assert.throws(() => M.analyze([], -1));
  assert.throws(() => M.analyze([], 337));
  assert.throws(() => M.fixture('commerce', 100, 0, 24));
  assert.throws(() => M.fixture('commerce', 2000001, 42, 24));
  assert.throws(() => M.defaults('__proto__'));
});

// Independent check: reconstruct the set of promises on time before but late
// after the incident. Group by filtering per customer rather than streaming.
test('seeded reference agrees on exact impacted items, customers and dollars across sectors', () => {
  for (const sector of ['commerce', 'service', 'manufacturing', 'software', 'advisory']) {
    for (const [seed, delay, resource] of [[1, 0, 'R1'], [73, 17, 'R3'], [911, 336, 'R1']]) {
      const raw = [...M.rows(sector, 751, seed)];
      const open = raw.filter(r => r.state === 'open' && r.resource === resource);
      const before = open.filter(r => r.due - r.planned >= 0);
      const onTimeAfter = new Set(open.filter(r => r.due - r.planned >= delay).map(r => r.id));
      const hit = before.filter(r => !onTimeAfter.has(r.id));
      const result = M.analyze(raw, delay, 'demo', resource);
      const customerIds = [...new Set(hit.map(r => r.customer))].sort();
      const sum = xs => xs.reduce((n, row) => n + row.amount, 0);
      assert.equal(result.affected, hit.length);
      assert.equal(result.exposure, sum(hit));
      assert.equal(result.safe, onTimeAfter.size);
      assert.equal(result.prelate, open.length - before.length);
      assert.deepEqual(result.impacted.map(g => g.customer).sort(), customerIds);
      for (const group of result.impacted) {
        const match = hit.filter(r => r.customer === group.customer);
        assert.equal(group.count, match.length);
        assert.equal(group.exposure, sum(match));
        assert.deepEqual(group.items.map(r => r.id).sort(), match.map(r => r.id).sort());
      }
    }
  }
});

test('10,000-item commerce simulation round-trips through CLI audit without authorizing real tasks', t => {
  const dir = sandbox(t), generated = path.join(dir, 'generated'), audited = path.join(dir, 'audit');
  const sim = cli('simulate', generated, 'commerce', '10000', '42', '24');
  assert.equal(sim.status, 0, sim.stderr);
  const summary = read(generated, 'summary.json').summary;
  assert.deepEqual(summary, {
    sector: 'commerce', rows: 10000, delay_hours: 24, unrelated: 7965, closed: 398, already_late: 166,
    within_buffer: 858, hit_rows: 613, customers: 556, exposed_cents: 38852800,
    expected_loss_cents: 7770560, existing_tickets: 59, eligible: 386, selected: 25,
    projected_net_cents: 138628
  });
  const batch = read(generated, 'tasks.json');
  assert.equal(batch.tasks.length, 25);
  assert.equal(new Set(batch.tasks.map(t => t.customer)).size, 25);
  assert.equal(Object.hasOwn(batch, 'approved'), false);
  const audit = cli('audit', audited, path.join(generated, 'input.json'));
  assert.equal(audit.status, 0, audit.stderr);
  assert.deepEqual(read(audited, 'summary.json').summary, summary);
  assert.equal(read(audited, 'summary.json').synthetic, false);
  assert.deepEqual(read(audited, 'affected.json'), read(generated, 'affected.json'));
  assert.equal(fs.existsSync(path.join(audited, 'tasks.json')), false);
  assert.notEqual(cli('simulate', generated).status, 0);
});

test('DOT fixture checks the aggregate denominator, rankings, record uniqueness and period', () => {
  const rows = lab.dot(), result = M.publicTotals(rows);
  assert.equal(rows.length, 12);
  assert.equal(result.total, 607577);
  assert.equal(result.affected, 10019);
  assert.equal(result.rate, 10019 / 607577);
  assert.equal(result.byCount[0].entity, 'American Airlines');
  assert.equal(result.byRate[0].entity, 'PSA Airlines');
  for (const patch of [{ entity: rows[1].entity }, { period: '2026-05' },
    { affected: rows[0].total + 1 }, { total: 0 }, { affected: rows[0].affected - 1 }]) {
    assert.throws(() => M.publicTotals([{ ...rows[0], ...patch }, ...rows.slice(1)]));
  }
  assert.throws(() => M.publicTotals(rows.slice(1)));
});
