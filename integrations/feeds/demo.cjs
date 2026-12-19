'use strict';
// One command that shows the whole Phase 2 path on this computer:
//   start both mock systems -> read and verify them -> save the pair ->
//   run the existing decision engine -> print the result.
//
//   node integrations/feeds/demo.cjs                         healthy run
//   node integrations/feeds/demo.cjs missing_record          break the order feed
//   node integrations/feeds/demo.cjs wrong_organization support
//   node integrations/feeds/demo.cjs all                     try every failure in turn
//   node integrations/feeds/demo.cjs approval                propose, approve, replay, then block a changed source
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const feeds = {orders: require('../../mock-feeds/orders/server.cjs'), support: require('../../mock-feeds/support/server.cjs')};
const {scenarios} = require('../../mock-feeds/shared/scenarios.cjs');
const {pull} = require('./pull.cjs');
const {preview, run} = require('../../run.cjs');
const {executeLive} = require('../../execute.cjs');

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

// The approval half: what a manager's "yes" goes through.
async function approval() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-demo-'));
  const quick = {timeoutMs: 400, retries: 2, backoffMs: 20, maxWaitMs: 50};
  const orders = feeds.orders.create({capturedAt: 'now'});
  let support = feeds.support.create({capturedAt: 'now'});
  const steps = [];
  try {
    const ordersUrl = (await orders.listen(0)).url, supportAt = await support.listen(0);
    const input = path.join(work, 'input'), proposal = path.join(work, 'proposal'), db = path.join(work, 'demo.sqlite');
    await pull({ordersUrl, supportUrl: supportAt.url, outDir: input, ...quick});
    run(input, proposal);
    const route = JSON.parse(fs.readFileSync(path.join(proposal, 'approval.json'), 'utf8')).route;
    steps.push({step: '1. Pull both systems and build a proposal', result: route});
    const tryApprove = async (file, flag) => {
      try {
        const r = await executeLive(input, proposal, file, flag, quick);
        return 'created ' + r.created + ', verified ' + r.verified;
      } catch (error) {
        return error.name === 'FeedProblem' ? 'BLOCKED (' + error.code + ')' : error.message;
      }
    };
    steps.push({step: '2. Try to execute without a manager', result: await tryApprove(db)});
    steps.push({step: '3. Approve. Both systems are read again first', result: await tryApprove(db, '--approve')});
    steps.push({step: '4. Approve again. Nothing is duplicated', result: await tryApprove(db, '--approve')});
    // The support system now publishes a new snapshot in which C9 has a ticket.
    await support.close();
    support = feeds.support.create({capturedAt: 'now', scenario: 'snapshot_change'});
    await support.listen(supportAt.port);
    steps.push({step: '5. Support system changes, then someone approves the old proposal', result: await tryApprove(path.join(work, 'second.sqlite'), '--approve')});
    return steps;
  } finally {
    await Promise.all([orders.close(), support.close()]);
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
  if (scenario === 'approval') {
    for (const {step, result} of await approval()) console.log(step + '\n  ' + result);
    return;
  }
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
module.exports = {attempt, approval};
