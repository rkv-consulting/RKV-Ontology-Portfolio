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

const {ConditionalDesk} = require('../lab/destination.cjs');
function request(customer) {
  return {key:'demo/shift/internal_review/'+customer, version:'v1',
    payload:{tenant:'demo',kind:'internal_review',incident:'shift',customer,
      owner:'Ops',orderIds:['K3'],exposureCents:500000}};
}

test('conditional batch preflight rejects malformed tails before any receiver work', t => {
  let checks=0;
  const desk=new ConditionalDesk(':memory:',()=>{checks++;return 'v1';});
  t.after(()=>desk.close());
  const first=request('C9'), second=request('C7');
  for(const tail of [null,undefined,{},first,{...second,version:''},
    {...second,payload:{...second.payload,tenant:'other'}},
    {...second,payload:{...second.payload,exposureCents:NaN}}]) {
    assert.throws(()=>desk.submit([first,tail]));
    assert.equal(desk.count(),0);
  }
  assert.throws(()=>desk.submit([first,,second]));
  assert.equal(checks,0);
});

test('lost receiver reply stays unknown even if its message resembles a refusal', t => {
  class LostReply extends ConditionalDesk {
    create(key,body,version) {
      const ticket=super.create(key,body,version);
      if(body.customer==='C9') throw Error('Assignment changed');
      return ticket;
    }
  }
  const name=file(t), items=['C9','C7','C1'].map(request);
  const current=key=>key===items[1].key?'v2':'v1';
  const desk=new LostReply(name,current);
  try {
    assert.deepEqual(desk.submit(items),[
      {key:items[0].key,status:'UNKNOWN'},
      {key:items[1].key,status:'REJECTED'},
      {key:items[2].key,status:'ACCEPTED',receipt:'SD-2'}
    ]);
  } finally {desk.close();}
  const reopened=new ConditionalDesk(name,current);
  t.after(()=>reopened.close());
  assert.deepEqual(reopened.lookup(items[0].key),{id:'SD-1',key:items[0].key,payload:items[0].payload});
  assert.equal(reopened.lookup(items[1].key),null);
  assert.equal(reopened.count(),2);
});

test('receiver pins batch contents but rechecks authority for each item', t => {
  const items=['C9','C7','C1'].map(request);
  let authority='v1';
  const desk=new ConditionalDesk(':memory:',key=>{
    if(key===items[0].key) {
      items[1].payload.owner='Changed';
      items[2].version='v2';
    }
    if(key===items[2].key) authority='v2';
    return authority;
  });
  t.after(()=>desk.close());
  assert.deepEqual(desk.submit(items).map(r=>r.status),['ACCEPTED','ACCEPTED','REJECTED']);
  assert.equal(desk.lookup(items[1].key).payload.owner,'Ops');
  assert.equal(desk.lookup(items[2].key),null);
});
