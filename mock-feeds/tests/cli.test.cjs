'use strict';
// Starts each server the way a person would, as its own process.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {parseOptions} = require('../shared/cli.cjs');

const script = feed => path.join(__dirname, '..', feed, 'server.cjs');

function launch(t, feed, ...args) {
  const child = spawn(process.execPath, [script(feed), '--port', '0', ...args], {stdio: ['ignore', 'pipe', 'pipe']});
  t.after(() => child.kill());
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('Server did not start: ' + output)), 5000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve({url: match[1], child}); }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('exit', code => { clearTimeout(timer); reject(Error('Server exited with ' + code + ': ' + output)); });
  });
}

test('each feed starts as a separate process and stops on request', async t => {
  const [orders, support] = await Promise.all([launch(t, 'orders'), launch(t, 'support', '--scenario', 'missing_record')]);
  assert.notEqual(orders.url, support.url);
  const manifest = await (await fetch(orders.url + '/manifest')).json();
  assert.equal(manifest.expected_count, 9);
  const page = await (await fetch(support.url + '/accounts')).json();
  assert.deepEqual(page.items.map(i => i.customer_id), ['C8', 'C1']);

  const stopped = new Promise(resolve => orders.child.once('exit', resolve));
  orders.child.kill('SIGTERM');
  assert.equal(await stopped, 0);
  await assert.rejects(fetch(orders.url + '/manifest'));
  // The support system keeps running after the order system stops.
  assert.equal((await fetch(support.url + '/manifest')).status, 200);
});

test('incorrect command-line input exits with a readable message', () => {
  for (const [args, message] of [
    [['--scenario', 'nope'], /Unknown scenario "nope"/],
    [['--scenario', 'wrong_organization'], /only applies to the support feed/],
    [['--port', 'abc'], /--port must be a whole number/],
    [['--port', '70000'], /65535/],
    [['--page-size', '0'], /page-size/],
    [['--dataset', 'synthetic', '--count', '3'], /count must be/],
    [['--fail-times', 'often'], /--fail-times must be a whole number/],
    [['--unknown'], /Unknown option/]
  ]) {
    const result = spawnSync(process.execPath, [script('orders'), ...args], {encoding: 'utf8', timeout: 5000});
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, message);
  }
});

test('--list-scenarios shows only what applies to that feed', () => {
  const list = feed => spawnSync(process.execPath, [script(feed), '--list-scenarios'], {encoding: 'utf8'}).stdout;
  assert.match(list('orders'), /^missing_record/m);
  assert.match(list('orders'), /^misassigned_customer/m);
  assert.doesNotMatch(list('orders'), /^wrong_organization/m);
  assert.match(list('support'), /^wrong_organization/m);
  assert.doesNotMatch(list('support'), /^misassigned_customer/m);
});

test('options are parsed into settings', () => {
  assert.deepEqual(parseOptions([], 4101),
    {help: false, listScenarios: false, port: 4101, scenario: 'none', dataset: 'incident', capturedAt: undefined});
  const parsed = parseOptions(['--port', '5000', '--scenario', 'timeout', '--fail-times', 'always', '--page-size', '3',
    '--dataset', 'synthetic', '--seed', '7', '--count', '20'], 4101);
  assert.equal(parsed.port, 5000);
  assert.equal(parsed.failTimes, Infinity);
  assert.equal(parsed.pageSize, 3);
  assert.deepEqual([parsed.dataset, parsed.seed, parsed.count], ['synthetic', 7, 20]);
});
