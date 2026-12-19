'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {sample, verify, matrix} = require('../lab/matrix.cjs');
const model = require('../demo/core.js');

test('matrix checks all profiles deterministically without comparing clock or RSS noise', () => {
  for (const sector of Object.keys(model.profiles)) {
    const a = sample(sector, 250).result;
    assert.deepEqual(sample(sector, 250).result, a);
    assert.equal(a.total, 250);
    assert.equal(a.unrelated + a.closed + a.prelate + a.safe + a.affected, 250);
    assert.equal(a.selected, Math.min(a.eligible, 25));
  }
  const x = sample('commerce', 10000).result;
  assert.deepEqual([x.affected, x.customers, x.exposedCents, x.ticketHolds, x.eligible,
    x.selected, x.netCents], [613, 556, 38852800, 59, 386, 25, 138628]);
});

test('independent check catches wrong item, bad cents, break-even, duplicate and misranked work', () => {
  const p = {...model.defaults('commerce'), capacity:1};
  const row = (id, customer, amount, extra={}) => ({
    tenant:'demo', resource:'R1', planned:1, due:2, state:'open', ticket:false,
    id, customer, amount, ...extra
  });
  const input = [
    row('1', 'CB', 40000), row('2', 'CA', 20000), row('3', 'CA', 20000),
    row('4', 'CC', 30000), // Exactly $12 projected contribution for $12 review.
    row('5', 'CD', 70000, {ticket:true}), row('6', 'CE', 90000, {due:25})
  ];
  const data = model.analyze(input, p.hours);
  const plan = model.plan(data, p);
  const x = verify(input, data, plan, p);
  assert.deepEqual([x.customerIds, x.affected, x.eligible, x.netCents], [['CA'], 5, 2, 400]);
  const wrong = structuredClone(data);
  const altered = structuredClone(plan);
  altered.selected[0].items[0].id='WRONG';
  assert.throws(()=>verify(input,data,altered,p),/selected payload/);
  wrong.impacted[0].items[0].id = 'wrong';
  assert.throws(() => verify(input, wrong, plan, p), /impacted item/);
  assert.throws(() => verify(input, {...data, exposure:1}, plan, p), /exposure cents/);
  assert.throws(() => verify(input, data, {...plan, eligible:3}, p), /benefit/);
  for (const selected of [[...plan.selected, ...plan.selected], [{customer:'CB'}]])
    assert.throws(() => verify(input, data, {...plan, selected}, p), /ranked/);
});

test('matrix rejects unsupported flags, sizes and profiles before processing', () => {
  assert.throws(() => matrix(['--all']), /Usage/);
  assert.throws(() => matrix(['--million', '--million']), /Usage/);
  assert.throws(() => sample('commerce', 10000000), /Unknown matrix case/);
  assert.throws(() => sample('__proto__', 250), /Unknown matrix case/);
});
