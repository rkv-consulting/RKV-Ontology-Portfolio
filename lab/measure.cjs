'use strict';
// Run: node lab/measure.cjs. Each sample gets fresh servers and a fresh Node process.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {preview} = require('../integrations/http/preview.cjs');
const {controlFor, EARLY} = require('./controls.cjs');
const {loadWorld} = require('../mock-feeds/shared/dataset.cjs');
const ordersApi = require('../mock-feeds/orders/server.cjs');
const supportApi = require('../mock-feeds/support/server.cjs');
const sizes = [250, 10000];
const seed = 42, limit = 100;

// Use UTC timestamps directly, independent of the reader's hour conversion,
// grouping and scoring code. The data itself comes from the same simulator.
function expectedFor(fixture) {
  return loadWorld(fixture).commitments.reduce((totals, row) => {
    const slack = Date.parse(row.promised_deadline_at) - Date.parse(row.planned_completion_at);
    if (row.resource_id === 'R1' && row.status === 'open' && slack >= 0 && slack < 86400000) {
      totals.lateOrders++;
      totals.exposedCents += row.amount_cents;
    }
    return totals;
  }, {lateOrders: 0, exposedCents: 0});
}

async function sample(count) {
  assert.ok(sizes.includes(count));
  const fixture = {capturedAt: EARLY, dataset: 'synthetic', seed, count};
  const control = controlFor(fixture);
  let requests = 0;
  const options = {...fixture, log: () => requests++};
  const a = ordersApi.create(options), b = supportApi.create(options);
  try {
    const {url: orders} = await a.listen(0);
    const {url: support} = await b.listen(0);
    const start = performance.now();
    const {forecast} = await preview({orders, support, control, clock: () => Date.parse(EARLY), limit});
    const ms = performance.now() - start;
    const peakRssKiB = process.resourceUsage().maxRSS;
    const {lateOrders, exposedCents} = forecast;
    assert.deepEqual({lateOrders, exposedCents}, expectedFor(fixture));
    return {ms: +ms.toFixed(2), requests, peakRssKiB, lateOrders, exposedCents};
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

function measure(count) {
  const runs = Array.from({length: 3}, () => JSON.parse(
    execFileSync(process.execPath, [__filename, String(count)], {encoding: 'utf8'})
  ));
  return {orders: count, medianMs: runs.map(r => r.ms).sort((a,b) => a - b)[1], runs};
}

async function main() {
  if (process.argv[2]) return sample(Number(process.argv[2]));
  return {
    node: process.version, platform: process.platform, arch: process.arch, seed, limit, capturedAt: EARLY,
    scope: 'Three fresh processes per size. Time covers one loopback HTTP preview including both feeds, validation and scoring. Excludes setup, control generation, result checks, storage and actions.',
    memory: 'Peak process RSS in KiB through preview, including Node, setup, both mock servers and client.',
    verification: 'All affected counts and exposures matched a separate raw timestamp calculation on the same synthetic data.',
    results: sizes.map(measure)
  };
}
main().then(result => console.log(JSON.stringify(result, null, 2))).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
