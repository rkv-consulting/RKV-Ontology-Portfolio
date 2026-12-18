'use strict';
// Read both mock systems, verify the pair, and only then save it as a
// snapshot folder in the format run.cjs and execute.cjs already use:
//   commitments.csv, accounts.csv, manifest.json  (+ source.json for provenance)
// If anything is wrong, no folder is left behind.
//
//   node integrations/feeds/pull.cjs ORDERS_URL SUPPORT_URL NEW_DIR [--as-of TIME] [--max-age-hours N]
const fs = require('node:fs');
const path = require('node:path');
const {readFeed, FeedProblem, isIso} = require('./read.cjs');
const {verifyPair} = require('./verify.cjs');

async function pull({ordersUrl, supportUrl, outDir, tenant = 'demo', asOf = new Date(), maxAgeHours = 24, maxSkewMinutes = 60, ...readOptions}) {
  if (typeof outDir !== 'string' || !outDir) throw Error('Choose an output folder');
  if (fs.existsSync(outDir)) throw Error('Choose a new output folder. ' + outDir + ' already exists.');
  // The two systems are independent, so read them at the same time.
  const [orders, support] = await Promise.all([
    readFeed('orders', ordersUrl, readOptions),
    readFeed('support', supportUrl, readOptions)
  ]);
  const {rows, accounts} = verifyPair(orders, support, {tenant, asOf, maxAgeHours, maxSkewMinutes});

  const files = {
    'commitments.csv': ['tenant,id,customer,resource,planned,due,amount,state',
      ...rows.map(r => [r.tenant, r.id, r.customer, r.resource, r.planned, r.due, r.amount, r.state].join(','))].join('\n') + '\n',
    'accounts.csv': ['tenant,customer,ticket', ...accounts.map(a => [tenant, a.customer, a.ticket].join(','))].join('\n') + '\n',
    // Expected IDs come from the SOURCE manifests, never from what was received.
    'manifest.json': JSON.stringify({tenant, commitments: orders.manifest.expected_ids,
      accounts: [...support.manifest.expected_ids].sort()}, null, 2) + '\n',
    'source.json': JSON.stringify({
      verified_as_of: asOf.toISOString(),
      feeds: Object.fromEntries([orders, support].map(({feed, manifest, items}) => [feed, {
        url: new URL(feed === 'orders' ? ordersUrl : supportUrl).origin, // where to look again before approval
        snapshot_id: manifest.snapshot_id, batch_id: manifest.batch_id, captured_at: manifest.captured_at,
        content_sha256: manifest.content_sha256, records: items.length
      }]))
    }, null, 2) + '\n'
  };
  fs.mkdirSync(outDir, {recursive: false, mode: 0o700});
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(outDir, name), text, {flag: 'wx', mode: 0o600});
  } catch (error) {
    fs.rmSync(outDir, {recursive: true, force: true});
    throw error;
  }
  return {outDir, orders: orders.items.length, accounts: support.items.length,
    snapshots: {orders: orders.manifest.snapshot_id, support: support.manifest.snapshot_id}};
}

function parseCli(args) {
  const positional = [], options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--as-of') {
      if (!isIso(args[++i])) throw Error('--as-of must look like 2026-12-18T13:00:00.000Z');
      options.asOf = new Date(args[i]);
    } else if (args[i] === '--max-age-hours') {
      options.maxAgeHours = Number(args[++i]);
      if (!(options.maxAgeHours > 0)) throw Error('--max-age-hours must be a positive number');
    } else if (args[i] === '--max-skew-minutes') {
      options.maxSkewMinutes = Number(args[++i]);
      if (!(options.maxSkewMinutes >= 0)) throw Error('--max-skew-minutes must be zero or more');
    } else if (args[i] === '--page-size') {
      options.pageSize = Number(args[++i]);
      if (!(Number.isSafeInteger(options.pageSize) && options.pageSize >= 1 && options.pageSize <= 100)) throw Error('--page-size must be a whole number from 1 to 100');
    } else if (args[i].startsWith('--')) throw Error('Unknown option ' + args[i]);
    else positional.push(args[i]);
  }
  if (positional.length !== 3) throw Error('Usage: node integrations/feeds/pull.cjs ORDERS_URL SUPPORT_URL NEW_DIR [--as-of TIME] [--max-age-hours N] [--max-skew-minutes N] [--page-size N]');
  const [ordersUrl, supportUrl, outDir] = positional;
  return {ordersUrl, supportUrl, outDir, ...options};
}

if (require.main === module) {
  (async () => {
    try {
      const token = process.env.MOCK_FEED_TOKEN || undefined;
      console.log(JSON.stringify(await pull({...parseCli(process.argv.slice(2)), token}), null, 2));
    } catch (error) {
      console.error(error instanceof FeedProblem ? 'Blocked (' + error.code + '): ' + error.message : error.message);
      process.exitCode = 1;
    }
  })();
}
module.exports = {pull, parseCli};
