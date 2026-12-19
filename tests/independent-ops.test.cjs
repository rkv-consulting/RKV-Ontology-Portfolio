'use strict';
// Independent QA tables for adapters/manufacturing.cjs and adapters/maintenance.cjs.
// Written from the stated contract only. The implementations were not read.
// Contract: assess(rows) is pure, offline and synchronous. It returns an array,
// in input order, of exactly {id, decision, reason}, and throws on any bad input.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {inspect} = require('node:util');
const {validId} = require('../integrations/feeds/read.cjs');

const MAX = Number.MAX_SAFE_INTEGER;
const load = name => require(path.join(__dirname, '..', 'adapters', name + '.cjs')).assess;
const show = value => inspect(value, {breakLength: Infinity}).slice(0, 40);

const GOOD_IDS = ['a', '0', 'Z-', '9_', 'A1_b-2', 'a'.repeat(50)];
const BAD_IDS = [null, '', 1, '_a', '-a', 'a b', 'a.b', 'a/b', 'a\n', ' a', 'é', 'a'.repeat(51), ['a'], {}];
const BAD_TENANTS = [null, '', 'Demo', 'DEMO', 'demo ', ' demo', 'other', 1, true, ['demo']];
const BAD_COUNTS = [-1, 1.5, MAX + 1, NaN, Infinity, -Infinity, '1', '', null, true, 1n, [1], {}];
const BAD_FLAGS = [null, 0, 1, 'true', 'false', '', [], {}];
const BAD_ROWS = [null, undefined, 0, 'row', true, []];
const NOT_ARRAYS = [undefined, null, 0, 'rows', {}, {length: 0}];

const SPECS = {
  manufacturing: {
    base: {tenant: 'demo', id: 'm1', required: 5, available: 5, qualityHold: false, openCase: false},
    counts: ['required', 'available'],
    flags: ['qualityHold', 'openCase'],
    enums: {},
    // [label, changes to base, decision, reason]. The first matching rule wins.
    decisions: [
      ['quality hold beats sufficient stock and open case', {qualityHold: true, available: 9, openCase: true}, 'HOLD', 'QUALITY'],
      ['quality hold with a shortage', {qualityHold: true, available: 0}, 'HOLD', 'QUALITY'],
      ['available equals required', {}, 'CLEAR', 'SUFFICIENT'],
      ['available above required', {available: 6}, 'CLEAR', 'SUFFICIENT'],
      ['sufficient stock beats open case', {openCase: true}, 'CLEAR', 'SUFFICIENT'],
      ['smallest requirement met', {required: 1, available: 1}, 'CLEAR', 'SUFFICIENT'],
      ['largest safe counts met', {required: MAX, available: MAX}, 'CLEAR', 'SUFFICIENT'],
      ['one short with open case', {available: 4, openCase: true}, 'HOLD', 'OPEN_CASE'],
      ['nothing available with open case', {available: 0, openCase: true}, 'HOLD', 'OPEN_CASE'],
      ['one short', {available: 4}, 'REVIEW', 'SHORTAGE'],
      ['nothing available for smallest requirement', {required: 1, available: 0}, 'REVIEW', 'SHORTAGE'],
      ['one short at largest safe count', {required: MAX, available: MAX - 1}, 'REVIEW', 'SHORTAGE']
    ],
    // Bad rows that an early decision rule could hide if validation ran late.
    alsoBad: [
      ['required 0', {required: 0}],
      ['required 0 with stock', {required: 0, available: 3}],
      ['quality hold with bad openCase', {qualityHold: true, openCase: 'no'}],
      ['quality hold with bad available', {qualityHold: true, available: -1}],
      ['sufficient stock with bad openCase', {available: 9, openCase: 1}]
    ]
  },
  maintenance: {
    base: {tenant: 'demo', id: 'w1', priority: 'routine', minutesToDue: 60, etaMinutes: 30, accessConfirmed: true, openCase: false},
    counts: ['minutesToDue', 'etaMinutes'],
    flags: ['accessConfirmed', 'openCase'],
    enums: {priority: [null, '', 'Emergency', 'EMERGENCY', 'ROUTINE', 'routine ', 'urgent', 0, true, ['routine']]},
    decisions: [
      ['emergency beats open case, access and lateness', {priority: 'emergency', openCase: true, accessConfirmed: false, etaMinutes: 61}, 'ESCALATE', 'EMERGENCY'],
      ['emergency that is otherwise clean', {priority: 'emergency'}, 'ESCALATE', 'EMERGENCY'],
      ['open case beats access and lateness', {openCase: true, accessConfirmed: false, etaMinutes: 61}, 'HOLD', 'OPEN_CASE'],
      ['open case that is otherwise clean', {openCase: true}, 'HOLD', 'OPEN_CASE'],
      ['no access beats lateness', {accessConfirmed: false, etaMinutes: 61}, 'HOLD', 'ACCESS'],
      ['no access but on time', {accessConfirmed: false}, 'HOLD', 'ACCESS'],
      ['one minute late', {etaMinutes: 61}, 'REVIEW', 'LATE'],
      ['due now, arriving in one minute', {minutesToDue: 0, etaMinutes: 1}, 'REVIEW', 'LATE'],
      ['late at largest safe count', {minutesToDue: MAX - 1, etaMinutes: MAX}, 'REVIEW', 'LATE'],
      ['eta equals due', {etaMinutes: 60}, 'CLEAR', 'ON_TIME'],
      ['eta under due', {}, 'CLEAR', 'ON_TIME'],
      ['both zero', {minutesToDue: 0, etaMinutes: 0}, 'CLEAR', 'ON_TIME'],
      ['both at largest safe count', {minutesToDue: MAX, etaMinutes: MAX}, 'CLEAR', 'ON_TIME'],
      ['eta zero, due at largest safe count', {minutesToDue: MAX, etaMinutes: 0}, 'CLEAR', 'ON_TIME']
    ],
    alsoBad: [
      ['emergency with bad accessConfirmed', {priority: 'emergency', accessConfirmed: 'yes'}],
      ['emergency with bad etaMinutes', {priority: 'emergency', etaMinutes: -1}],
      ['emergency with bad openCase', {priority: 'emergency', openCase: 0}],
      ['open case with bad accessConfirmed', {openCase: true, accessConfirmed: null}],
      ['no access with bad minutesToDue', {accessConfirmed: false, minutesToDue: 1.5}]
    ]
  }
};

// The result must be a real array of plain {id, decision, reason} records.
function same(actual, expected) {
  assert.ok(Array.isArray(actual), 'assess must return an array, got ' + show(actual));
  assert.deepStrictEqual(actual.map(item => ({...item})), expected);
}

// Every bad input the contract names, as [label, rows].
function badInputs(spec) {
  const b = spec.base, other = {...b, id: 'other-1'}, cases = [];
  const one = (label, row) => cases.push([label, [row]]);
  for (const key of Object.keys(b)) {
    const row = {...b};
    delete row[key];
    one('missing ' + key, row);
    one(key + ' undefined', {...b, [key]: undefined});
  }
  for (const v of BAD_ROWS) one('row ' + show(v), v);
  for (const v of BAD_TENANTS) one('tenant ' + show(v), {...b, tenant: v});
  for (const v of BAD_IDS) one('id ' + show(v), {...b, id: v});
  for (const key of spec.counts) for (const v of BAD_COUNTS) one(key + ' ' + show(v), {...b, [key]: v});
  for (const key of spec.flags) for (const v of BAD_FLAGS) one(key + ' ' + show(v), {...b, [key]: v});
  for (const [key, values] of Object.entries(spec.enums)) for (const v of values) one(key + ' ' + show(v), {...b, [key]: v});
  for (const [label, changes] of spec.alsoBad) one(label, {...b, ...changes});

  const hole = [b]; hole[2] = other;            // gap in the middle
  const tail = [b]; tail.length = 2;            // gap at the end
  cases.push(['sparse array, middle hole', hole], ['sparse array, trailing hole', tail], ['sparse array, only a hole', new Array(1)]);
  cases.push(['duplicate id, adjacent', [b, {...b}]]);
  cases.push(['duplicate id, apart and otherwise different', [b, other, {...spec.decisions[0][1], ...b}]]);
  cases.push(['one bad row after good rows', [b, other, {...b, id: 'other-2', tenant: 'other'}]]);
  cases.push(['one bad row before good rows', [{...b, id: 'bad id'}, other]]);
  return cases;
}

test('id tables agree with validId', () => {
  for (const id of GOOD_IDS) assert.equal(validId(id), true, show(id));
  for (const id of BAD_IDS) assert.equal(validId(id), false, show(id));
});

for (const [name, spec] of Object.entries(SPECS)) {
  const rowsFor = () => spec.decisions.map(([, changes], i) => ({...spec.base, ...changes, id: 'r' + i}));
  const wanted = () => spec.decisions.map(([, , decision, reason], i) => ({id: 'r' + i, decision, reason}));

  test(name + ': decision table, first matching rule wins', async t => {
    const assess = load(name);
    for (const [label, changes, decision, reason] of spec.decisions) {
      await t.test(label, () => same(assess([{...spec.base, ...changes}]), [{id: spec.base.id, decision, reason}]));
    }
  });

  test(name + ': shape, order and purity', async t => {
    const assess = load(name);
    await t.test('empty batch gives an empty array', () => same(assess([]), []));
    await t.test('batch keeps input order', () => same(assess(rowsFor()), wanted()));
    await t.test('reversed batch keeps its own order', () => same(assess(rowsFor().reverse()), wanted().reverse()));
    await t.test('accepts every valid id form', () => {
      same(assess(GOOD_IDS.map(id => ({...spec.base, id}))).map(item => ({id: item.id})), GOOD_IDS.map(id => ({id})));
    });
    await t.test('does not change its input and repeats its answer', () => {
      const rows = rowsFor(), before = structuredClone(rows);
      const first = assess(rows);
      assert.deepStrictEqual(rows, before);
      assert.notEqual(first, rows);
      same(assess(rows), first.map(item => ({...item})));
    });
    await t.test('works on frozen input', () => {
      same(assess(Object.freeze(rowsFor().map(Object.freeze))), wanted());
    });
  });

  test(name + ': throws on malformed input', async t => {
    const assess = load(name);
    for (const [label, rows] of badInputs(spec)) {
      await t.test(label, () => { assert.throws(() => assess(rows)); });
    }
  });

  // The contract speaks of an array of rows. Other containers are taken to be malformed.
  test(name + ': throws when rows is not an array (inferred)', async t => {
    const assess = load(name);
    for (const value of [...NOT_ARRAYS, spec.base, {length: 1, 0: spec.base}]) {
      await t.test('rows ' + show(value), () => { assert.throws(() => assess(value)); });
    }
  });
}
