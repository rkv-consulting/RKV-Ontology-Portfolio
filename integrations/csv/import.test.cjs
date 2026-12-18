'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { ingest } = require('./import.cjs');

const accounts = 'tenant,customer,ticket\r\nT,C1,false\r\nT,C2,true\r\n';
const header = 'tenant,id,customer,resource,planned,due,amount,state\n';
const row = 'T,A,C1,R1,-2,3,200,open';
function sample(t, source = accounts, commitments = header + row) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-import-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  fs.writeFileSync(path.join(dir, 'accounts.csv'), source);
  if (commitments !== null) fs.writeFileSync(path.join(dir, 'commitments.csv'), commitments);
  return dir;
}

test('joins by account, preserves order, cents, states and repeat commitments', t => {
  const dir = sample(t, accounts, header + row + '\nT,B,C2,R2,0,0,0,completed\nT,C,C1,R1,1,1,900,cancelled\n');
  assert.deepEqual(ingest(dir, 'T'), [
    { tenant:'T', id:'A', customer:'C1', resource:'R1', planned:-2, due:3, amount:200, state:'open', ticket:false },
    { tenant:'T', id:'B', customer:'C2', resource:'R2', planned:0, due:0, amount:0, state:'completed', ticket:true },
    { tenant:'T', id:'C', customer:'C1', resource:'R1', planned:1, due:1, amount:900, state:'cancelled', ticket:false }
  ]);
});

test('rejects cross-tenant rows, duplicates, invalid flags and missing account links', t => {
  for (const [source, message] of [['T,C1,true', /duplicate customer/], ['U,C9,true', /wrong tenant/],
    ['T,C9,no', /invalid ticket/], ['T,,false', /invalid customer/]]) {
    assert.throws(() => ingest(sample(t, accounts + source), 'T'), message);
  }
  for (const [extra, message] of [[row,/duplicate commitment/], ['T,B,C3,R,0,0,99,open',/missing account/],
    ['U,B,C1,R,0,0,99,open', /wrong tenant/]]) {
    assert.throws(() => ingest(sample(t, accounts, header + row + '\n' + extra), 'T'), message);
  }
  assert.throws(() => ingest(sample(t), ''), /Invalid tenant/);
});

test('fails closed on missing or malformed feeds and out-of-range fields', t => {
  assert.throws(() => ingest(sample(t, accounts, null), 'T'), /ENOENT/);
  for (const body of [header, row, header + row + '\n\n', header + row + ',extra',
    ...['', '-1','1.1','1e2','10000000001','"80"',' 80'].map(v => header + row.replace('200', v)),
    ...['', '-1000000001', '1.1', '0x1'].map(v => header + row.replace('-2', v)),
    header + row.replace('open','unknown'), header + row.replace('R1','R 1')]) {
    assert.throws(() => ingest(sample(t, accounts, body), 'T'), /commitments.csv/);
  }
});
