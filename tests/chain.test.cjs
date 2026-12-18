'use strict';
// Only the public CLIs and their outputs are under test. No production helpers supply expected values.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const orders = [
  'tenant,id,customer,resource,planned,due,amount,state',
  'demo,K1,C7,R1,10,10,12011,open',
  'demo,K2,C8,R1,10,33,100000,open', // Prior ticket
  'demo,K3,C9,R1,10,11,46325,open',
  'demo,K4,C1,R1,10,32,30000,open',  // Exact break-even
  'demo,K5,C7,R1,10,13,20989,open',  // Same account as K1
  'demo,K6,C7,R1,10,34,99001,open',  // Exactly on time after delay
  'demo,K7,C9,R1,10,9,99002,open',   // Already late
  'demo,K8,C9,R1,10,11,99003,cancelled',
  'demo,K9,C7,R2,10,11,99004,open'
].join('\n') + '\n';
const accounts = 'tenant,customer,ticket\ndemo,C8,true\ndemo,C1,false\ndemo,C9,false\ndemo,C7,false\n';

function cli(...args) {
  const result = spawnSync(process.execPath, args, {cwd: root, encoding: 'utf8', timeout: 15000});
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function fixture(t, commitments = orders, customers = accounts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-chain-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const input = path.join(dir, 'input');
  const output = path.join(dir, 'output');
  fs.mkdirSync(input);
  fs.copyFileSync(path.join(root,'examples/incident/manifest.json'),path.join(input,'manifest.json'));
  fs.writeFileSync(path.join(input, 'commitments.csv'), commitments);
  fs.writeFileSync(path.join(input, 'accounts.csv'), customers);
  return {dir, input, output, run: () => cli('run.cjs', input, output)};
}

test('two exports to exact customer decisions to approved tasks, including replay after restart', t => {
  const {dir, input, output, run} = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const read = name => JSON.parse(fs.readFileSync(path.join(output, name), 'utf8'));
  // 209,325 cents exposed. The selected 79,325 cents yield 4% less two $12 responses.
  assert.deepEqual(read('summary.json'), {
    sector: 'commerce', rows: 9, delay_hours: 24, unrelated: 1, closed: 1, already_late: 1,
    within_buffer: 1, hit_rows: 5, customers: 4, exposed_cents: 209325,
    expected_loss_cents: 41865, existing_tickets: 1, eligible: 2, selected: 2,
    projected_net_cents: 773
  });
  assert.deepEqual(read('tasks.json'), {
    tenant: 'demo', incident: 'demo-001', tasks: [
      {customer: 'C9', exposure: 46325, count: 1, owner: 'Dispatch lead'},
      {customer: 'C7', exposure: 33000, count: 2, owner: 'Dispatch lead'}
    ]
  });

  const db = path.join(dir, 'demo.sqlite');
  const args = ['execute.cjs', input, output, db];
  assert.match(cli(...args).stderr, /Manager review required/);
  assert.equal(fs.existsSync(db), false);
  for (const created of [2, 0]) {
    const receipt = cli(...args, '--approve');
    assert.equal(receipt.status, 0, receipt.stderr);
    assert.deepEqual(JSON.parse(receipt.stdout), {route:'review', requested: 2, created, existing: 2 - created, verified: 2});
  }
  const {DatabaseSync} = require('node:sqlite');
  const connection = new DatabaseSync(db, {readOnly: true});
  try {
    const rows = connection.prepare('SELECT customer, exposure, count FROM tasks ORDER BY customer').all();
    assert.deepEqual(rows.map(r => [r.customer, r.exposure, r.count]), [['C7', 33000, 2], ['C9', 46325, 1]]);
  } finally {
    connection.close();
  }
});

for (const [reason, items, people, cause] of [
  ['missing account', orders, accounts.replace('demo,C7,false\n', ''), /missing account/],
  ['invalid fractional cents', orders.replace('20989', '20989.9'), accounts, /invalid amount/],
  ['mixed account tenants', orders, accounts.replace('demo,C7', 'other,C7'), /wrong tenant/],
  ['duplicated commitment', orders.replace('K5,', 'K1,'), accounts, /duplicate commitment/]
]) {
  test(reason + ' leaves no partial decision files', t => {
    const {output, run} = fixture(t, items, people);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, cause);
    assert.equal(fs.existsSync(output), false);
  });
}
