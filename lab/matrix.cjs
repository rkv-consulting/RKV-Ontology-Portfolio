'use strict';
// node lab/matrix.cjs [--million] > /tmp/rkv-matrix.json
// Each run measures a fresh process. No provider, credential or client data.
const assert = require('node:assert/strict');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const model = require('../demo/core.js');

const fees = {commerce:12, service:30, software:25, manufacturing:80, advisory:60};
const sizes = [250, 10000, 100000];
const seed = 42;
const resource = 'R1';
const maxHeapMiB = 768;
const timeoutMs = 60000;

// Second pass over the same generated rows. Check the engine's item evidence
// against the source and compute totals without using its planning functions.
function verify(source, data, plan, p) {
  const counts = {total:0, unrelated:0, closed:0, prelate:0, safe:0, affected:0};
  const groups = new Map();
  const actual = new Map(data.impacted.map(g => [g.customer, g]));
  let totalCents = 0;
  for (const r of source) {
    counts.total++;
    const slack = r.due - r.planned;
    if (r.resource !== resource) counts.unrelated++;
    else if (r.state !== 'open') counts.closed++;
    else if (slack < 0) counts.prelate++;
    else if (slack >= p.hours) counts.safe++;
    else {
      counts.affected++;
      totalCents += r.amount;
      let g = groups.get(r.customer);
      if (!g) {
        g = {customer:r.customer, count:0, cents:0, ticket:r.ticket};
        groups.set(r.customer, g);
      }
      const item = actual.get(r.customer)?.items[g.count++];
      assert(item && item.id === r.id && item.amount === r.amount &&
        item.planned === r.planned && item.due === r.due && item.late === p.hours - slack,
        'Incorrect impacted item ' + r.id);
      g.cents += r.amount;
    }
  }
  for (const [name, n] of Object.entries(counts)) assert.equal(data[name], n, name);
  assert.equal(data.exposure, totalCents, 'exposure cents');
  assert.equal(groups.size, data.impacted.length, 'customer count');

  // Exact integer millionths of a cent. A tie with the fee must be held.
  const rate = BigInt(p.risk) * BigInt(p.margin) * BigInt(p.recovery);
  const fee = 100n * BigInt(p.cost);
  const eligible = [];
  let held = 0;
  for (const g of groups.values()) {
    const row = actual.get(g.customer);
    assert(row.count === g.count && row.items.length === g.count &&
      row.exposure === g.cents && row.ticket === g.ticket, 'Invalid group ' + g.customer);
    if (g.ticket) held++;
    else if (BigInt(g.cents) * rate > fee * 1000000n) eligible.push(g);
  }
  eligible.sort((a,b) => b.cents - a.cents || (a.customer < b.customer ? -1 : a.customer > b.customer ? 1 : 0));
  const selected = eligible.slice(0, p.capacity);
  const customerIds = selected.map(g => g.customer);
  const selectedCents = selected.reduce((sum,g) => sum + g.cents, 0);
  const costCents = Number(fee) * selected.length;
  const netCents = Number((BigInt(selectedCents) * rate + 500000n) / 1000000n) - costCents;
  assert.equal(plan.existing, held, 'ticket holds');
  assert.equal(plan.eligible, eligible.length, 'positive benefit customers');
  assert.deepEqual(plan.selected.map(g => g.customer), customerIds, 'ranked customer IDs');
  assert.deepEqual(plan.selected,customerIds.map(id=>actual.get(id)), 'selected payload');
  assert.equal(plan.selectedExposure, selectedCents, 'selected exposure cents');
  assert.equal(plan.cost, costCents, 'cost cents');
  assert.equal(Math.round(plan.net), netCents, 'net cents');
  return {...counts, exposedCents:totalCents, customers:groups.size, ticketHolds:held,
    eligible:eligible.length, selected:customerIds.length, selectedCents, costCents, netCents, customerIds};
}

function sample(sector, size) {
  assert(Object.hasOwn(fees, sector) && [...sizes, 1000000].includes(size), 'Unknown matrix case');
  const p = model.defaults(sector);
  assert.deepEqual(p, {hours:24, risk:20, margin:40, recovery:50, capacity:25, cost:fees[sector]});
  const start = performance.now();
  const data = model.analyze(model.rows(sector, size, seed), p.hours, 'demo', resource);
  const plan = model.plan(data, p);
  const end = performance.now();
  const peakRssKiB = process.resourceUsage().maxRSS;
  const result = verify(model.rows(sector, size, seed), data, plan, p);
  assert.equal(result.total, size);
  return {result, elapsedMs:+(end-start).toFixed(2), peakRssKiB};
}

function matrix(args) {
  const large = args.length === 1 && args[0] === '--million';
  assert(!args.length || large, 'Usage: node lab/matrix.cjs [--million]');
  assert.deepEqual(Object.keys(model.profiles).sort(), Object.keys(fees).sort(), 'Update benchmark profiles');
  const cases = [];
  for (const size of large ? [...sizes, 1000000] : sizes) {
    for (const sector of Object.keys(fees)) {
      const runs = [];
      let expected;
      for (let pass = 0; pass < 2; pass++) {
        if (size === 1000000 && process.availableMemory() < 1536 * 1024 ** 2)
          throw Error('Million-row check requires at least 1.5 GiB available');
        const args = ['--max-old-space-size=' + maxHeapMiB, __filename, '--sample', sector, String(size)];
        if (size === 1000000) args.push('--million');
        const {result, ...metrics} = JSON.parse(execFileSync(process.execPath, args,
          {encoding:'utf8', timeout:timeoutMs, killSignal:'SIGKILL'}));
        if (pass) assert.deepEqual(result, expected, sector + ' ' + size + ' repeatability');
        else expected = result;
        runs.push(metrics);
      }
      cases.push({sector, size, result:expected, runs});
    }
  }
  return {
    machine:{node:process.version, platform:process.platform, arch:process.arch, cpu:os.cpus()[0]?.model,
      availableParallelism:os.availableParallelism(), totalMemoryMiB:Math.round(os.totalmem()/1024**2)},
    settings:{seed, resource, tenant:'demo', hours:24, risk:20, margin:40, recovery:50,
      costUsd:fees, capacity:25, maxHeapMiB, timeoutMs},
    measurement:'Two fresh sequential Node processes per case. elapsedMs covers synthetic generation, validation, grouping and planning. Peak process RSS in KiB includes startup through planning. Both exclude the second verification pass.',
    checks:'Each pass replays the same generator, verifies affected items, classifications, integer cents, customer totals, ticket holds, ranked capacity and modeled net. Selected customers and totals must match across launches.',
    limits:'Synthetic engine only. These profiles share one generator and scoring logic. Record count is not company size. No connector, database, concurrent traffic, AI, ticket writes or observed business outcomes are measured.',
    verified:true, cases
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--sample') {
    const size = Number(args[2]);
    assert(size === 1000000 ? args.length === 4 && args[3] === '--million' : args.length === 3);
    console.log(JSON.stringify(sample(args[1], size)));
  } else console.log(JSON.stringify(matrix(args), null, 2));
}
module.exports = {sample, verify, matrix};
