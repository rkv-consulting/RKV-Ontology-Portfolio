'use strict';
// One command that shows the whole Phase 2 path on this computer:
//   start both mock systems -> read and verify them -> save the pair ->
//   run the existing decision engine -> print the result.
//
//   node integrations/feeds/demo.cjs                         healthy run
//   node integrations/feeds/demo.cjs missing_record          break the order feed
//   node integrations/feeds/demo.cjs wrong_organization support
//   node integrations/feeds/demo.cjs all                     try every failure in turn
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const feeds = {orders: require('../../mock-feeds/orders/server.cjs'), support: require('../../mock-feeds/support/server.cjs')};
const {scenarios} = require('../../mock-feeds/shared/scenarios.cjs');
const {pull} = require('./pull.cjs');
const {preview} = require('../../run.cjs');

// Returns {ok: true, summary, tasks} or {ok: false, code, message}.
async function attempt(scenario = 'none', broken = 'orders', {failTimes} = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-demo-'));
  const servers = [];
  try {
    const urls = {};
    for (const [name, module] of Object.entries(feeds)) {
      // "now" makes the snapshot fresh against the real clock.
      const server = module.create({capturedAt: 'now', scenario: name === broken ? scenario : 'none', failTimes});
      servers.push(server);
      urls[name] = (await server.listen(0)).url;
    }
    const input = path.join(work, 'input');
    await pull({ordersUrl: urls.orders, supportUrl: urls.support, outDir: input,
      timeoutMs: 400, retries: 3, backoffMs: 20, maxWaitMs: 50});
    const result = preview(input);
    return {ok: true, summary: result.summary, tasks: result.tasks.tasks, route: result.approval.route};
  } catch (error) {
    if (error.name !== 'FeedProblem') throw error;
    return {ok: false, code: error.code, message: error.message};
  } finally {
    await Promise.all(servers.map(server => server.close()));
    fs.rmSync(work, {recursive: true, force: true});
  }
}

function describe(label, outcome) {
  if (!outcome.ok) return label + '\n  BLOCKED before any decision (' + outcome.code + '): ' + outcome.message;
  const {summary: s, tasks} = outcome;
  return label + '\n  VERIFIED. ' + s.hit_rows + ' newly late orders, ' + s.customers + ' customers, ' +
    tasks.length + ' proposed tasks (' + (tasks.map(t => t.customer).join(', ') || 'none') + '), route: ' + outcome.route;
}

async function main([scenario = 'none', broken = 'orders']) {
  if (!Object.hasOwn(feeds, broken)) throw Error('Second argument must be orders or support');
  if (scenario !== 'all') {
    console.log(describe('Scenario "' + scenario + '" on the ' + broken + ' feed', await attempt(scenario, broken)));
    return;
  }
  for (const [name, {feeds: only}] of Object.entries(scenarios)) {
    for (const feed of Object.keys(feeds)) {
      if (only && !only.includes(feed)) continue;
      if (name === 'none' && feed === 'support') continue;
      console.log(describe(name.padEnd(22) + feed, await attempt(name, feed)));
    }
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = {attempt};
