'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {SandboxDesk} = require('../lab/destination.cjs');

const payload = {
  tenant: 'demo', kind: 'internal_review', customer: 'C7',
  orders: [{id: 'K1', cents: 12011}, {id: 'K5', cents: 20989}]
};

function file(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-desk-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return path.join(dir, 'desk.sqlite');
}

test('destination keeps the same ticket across restarts and duplicate submissions', t => {
  const name = file(t);
  const desk = new SandboxDesk(name);
  let receipt;
  try {
    assert.equal(desk.lookup('A'), null);
    receipt = desk.create('A', payload);
    assert.ok(receipt.id);
    assert.deepEqual(receipt, {id: receipt.id, key: 'A', payload});
  } finally { desk.close(); }

  const reopened = new SandboxDesk(name);
  try {
    assert.deepEqual(reopened.lookup('A'), receipt);
    const reordered = {
      orders: payload.orders.map(({id, cents}) => ({cents, id})),
      customer: 'C7', kind: 'internal_review', tenant: 'demo'
    };
    assert.deepEqual(reopened.create('A', reordered), receipt);
    assert.equal(reopened.count(), 1);
  } finally { reopened.close(); }
});

test('two connections share key ownership and reject conflicting payloads', t => {
  const name = file(t);
  const first = new SandboxDesk(name);
  const second = new SandboxDesk(name);
  try {
    const original = first.create('A', payload);
    assert.deepEqual(second.create('A', payload), original);
    assert.throws(() => second.create('A', {...payload, orders: []}), /conflict/);
    assert.deepEqual(first.lookup('A'), original);
    assert.equal(second.count(), 1);
    assert.notEqual(second.create('B', payload).id, original.id);
    assert.equal(first.count(), 2);
  } finally { first.close(); second.close(); }
});

test('unsupported actions, invalid keys and lossy JSON never create tickets', () => {
  const desk = new SandboxDesk(':memory:');
  try {
    assert.throws(() => desk.create('A', {...payload, tenant: 'other'}), /tenant/);
    assert.throws(() => desk.create('B', {...payload, kind: 'refund'}), /kind/);
    assert.throws(() => desk.create('', payload), /key/);
    assert.throws(() => desk.create('C', {...payload, cost: NaN}), /JSON/);
    assert.equal(desk.count(), 0);
  } finally { desk.close(); }
});
