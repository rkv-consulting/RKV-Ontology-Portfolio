'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {loadWorld, isoToHour, hourToIso} = require('../shared/dataset.cjs');
const {start, get, walk, toEngineRows, decide} = require('./helpers.cjs');

const incident = path.join(__dirname, '../../examples/incident');
const csv = name => fs.readFileSync(path.join(incident, name), 'utf8').trim().split(/\r?\n/).slice(1).map(l => l.split(','));

test('the incident world matches examples/incident field for field', () => {
  const world = loadWorld();
  const asCsv = world.commitments.map(c => [world.tenant, c.order_id, c.customer_id, c.resource_id,
    String(isoToHour(world.time_origin, c.planned_completion_at)),
    String(isoToHour(world.time_origin, c.promised_deadline_at)), String(c.amount_cents), c.status]);
  assert.deepEqual(asCsv, csv('commitments.csv'));
  assert.deepEqual(world.accounts.map(a => [a.organization_id, a.customer_id, String(a.ticket_status === 'open')]),
    csv('accounts.csv'));

  // Same IDs as the hand-written manifest the CSV workflow already checks.
  const manifest = JSON.parse(fs.readFileSync(path.join(incident, 'manifest.json'), 'utf8'));
  assert.equal(world.tenant, manifest.tenant);
  assert.deepEqual(world.commitments.map(c => c.order_id), manifest.commitments);
  assert.deepEqual(world.accounts.map(a => a.customer_id).sort(), manifest.accounts);
});

test('hours and timestamps convert both ways without drift', () => {
  const origin = '2026-12-17T00:00:00.000Z';
  for (const hour of [-6, 0, 9, 34, 168]) assert.equal(isoToHour(origin, hourToIso(origin, hour)), hour);
  assert.equal(hourToIso(origin, 34), '2026-12-18T10:00:00.000Z');
});

test('synthetic data is reproducible from its seed and differs between seeds', () => {
  const a = loadWorld({dataset: 'synthetic', seed: 7, count: 50});
  const b = loadWorld({dataset: 'synthetic', seed: 7, count: 50});
  const c = loadWorld({dataset: 'synthetic', seed: 8, count: 50});
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.commitments, c.commitments);
  assert.equal(a.commitments.length, 50);
  assert.equal(new Set(a.commitments.map(x => x.order_id)).size, 50);
  const customers = new Set(a.accounts.map(x => x.customer_id));
  for (const order of a.commitments) {
    assert.ok(customers.has(order.customer_id), 'every order points to a known account');
    assert.ok(Number.isSafeInteger(order.amount_cents) && order.amount_cents > 0);
    assert.ok(['open', 'cancelled', 'completed'].includes(order.status));
  }
  for (const bad of [{seed: 0}, {seed: 1.5}, {count: 9}, {count: 10001}]) {
    assert.throws(() => loadWorld({dataset: 'synthetic', ...bad}), /must be a whole number/);
  }
});

test('captured-at moves the snapshot time and record timestamps together', () => {
  const world = loadWorld({capturedAt: '2027-01-05T08:00:00.000Z'});
  assert.equal(world.captured_at, '2027-01-05T08:00:00.000Z');
  assert.equal(world.commitments[0].updated_at, '2027-01-05T07:45:00.000Z');
  assert.equal(world.commitments[0].planned_completion_at, '2026-12-17T10:00:00.000Z'); // schedule unchanged
});

test('both servers serve the same synthetic world and the engine accepts it', async t => {
  const options = {dataset: 'synthetic', seed: 42, count: 30};
  const orders = await start(t, 'orders', options), support = await start(t, 'support', options);
  const manifest = (await get(orders + '/manifest')).body;
  assert.equal(manifest.snapshot_id, 'orders-synthetic-s42-n30-snap-0001');
  assert.equal(manifest.expected_count, 30);
  const read = await walk(orders, 'orders');
  assert.equal(read.pages.length, 15);
  assert.deepEqual(read.items.map(i => i.order_id), manifest.expected_ids);
  const accounts = (await walk(support, 'support', {limit: 100})).items;
  assert.equal(accounts.length, (await get(support + '/manifest')).body.expected_count);
  const result = decide(toEngineRows(manifest, read.items, accounts));
  assert.ok(result.lateOrders >= 0 && result.customers.length <= accounts.length);

  // A second, separately started server returns byte-identical records.
  const again = await start(t, 'orders', options);
  assert.deepEqual((await walk(again, 'orders')).items, read.items);
});

test('the synthetic generator matches the commerce generator in demo/core.js', () => {
  const core = require('../../demo/core.js');
  const world = loadWorld({dataset: 'synthetic', seed: 42, count: 500});
  const tickets = new Map(world.accounts.map(a => [a.customer_id, a.ticket_status === 'open']));
  const ours = world.commitments.map(c => ({tenant: world.tenant, id: c.order_id, customer: c.customer_id, resource: c.resource_id,
    planned: isoToHour(world.time_origin, c.planned_completion_at), due: isoToHour(world.time_origin, c.promised_deadline_at),
    amount: c.amount_cents, state: c.status, ticket: tickets.get(c.customer_id)}));
  assert.deepEqual(ours, [...core.rows('commerce', 500, 42)]);
});

test('ten thousand orders can be generated, served and read in full', async t => {
  const options = {dataset: 'synthetic', seed: 42, count: 10000};
  const url = await start(t, 'orders', options);
  const manifest = (await get(url + '/manifest')).body;
  const read = await walk(url, 'orders', {limit: 100, maxPages: 200});
  assert.equal(read.finished, true);
  assert.equal(read.pages.length, 100);
  assert.deepEqual(read.items.map(i => i.order_id), manifest.expected_ids);
});
