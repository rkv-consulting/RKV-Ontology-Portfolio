'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {assess} = require('../adapters/maintenance.cjs');

const base = Object.freeze({
  tenant: 'demo', id: 'visit-1', priority: 'routine', minutesToDue: 0,
  etaMinutes: 1, accessConfirmed: true, openCase: false
});

test('maintenance forecasts preserve order and apply the first matching rule', () => {
  const rows = Object.freeze([
    {...base, id: 'z', priority: 'emergency', openCase: true, accessConfirmed: false},
    {...base, id: 'b', openCase: true, accessConfirmed: false},
    {...base, id: 'a', accessConfirmed: false},
    base,
    {...base, id: 'zero', etaMinutes: 0},
    {...base, id: 'x'.repeat(50), minutesToDue: Number.MAX_SAFE_INTEGER}
  ].map(Object.freeze));
  const expected = [
    {id: 'z', decision: 'ESCALATE', reason: 'EMERGENCY'},
    {id: 'b', decision: 'HOLD', reason: 'OPEN_CASE'},
    {id: 'a', decision: 'HOLD', reason: 'ACCESS'},
    {id: 'visit-1', decision: 'REVIEW', reason: 'LATE'},
    {id: 'zero', decision: 'CLEAR', reason: 'ON_TIME'},
    {id: 'x'.repeat(50), decision: 'CLEAR', reason: 'ON_TIME'}
  ];
  assert.deepEqual(assess([]), []);
  assert.deepEqual(assess(rows), expected);
  assert.deepEqual(assess(rows), expected);
});

test('maintenance rejects malformed batches and duplicate IDs', () => {
  for (const rows of [null, {}, 'demo', [null], [[]], [42], [base, , base],
    new Array(1), [base, {...base, priority: 'emergency'}], [Object.create(base)]]) {
    assert.throws(() => assess(rows));
  }
});

test('even emergencies require every field and a valid demo record', () => {
  const urgent = {...base, id: 'urgent', priority: 'emergency'};
  const reject = row => assert.throws(() => assess([base, row]));
  for (const key of Object.keys(urgent)) {
    const row = {...urgent};
    delete row[key];
    reject(row);
  }
  reject({...urgent, extra: true});
  const minutes = [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '0', null, false];
  const flags = [0, 1, 'false', null, undefined];
  for (const [key, values] of Object.entries({
    tenant: ['other', 'Demo'], id: ['', '-a', 'a b', 'x'.repeat(51), 1],
    priority: ['urgent', 'Emergency', null], minutesToDue: minutes, etaMinutes: minutes,
    accessConfirmed: flags, openCase: flags
  })) {
    for (const value of values) reject({...urgent, [key]: value});
  }
});
