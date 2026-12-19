'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const shift = require('../lab/shift.cjs');
const {search} = require('../lab/shift-search.cjs');

const TENANTS = 500;
const ROLES = {commerce:'commerce-case-analyst', fieldService:'field-dispatcher',
  property:'property-coordinator', manufacturing:'quality-planner'};
const pad = i => String(i).padStart(3, '0');
const tenantOf = i => 'demo-t' + pad(i);

// Every tenant reuses the same record ids. Tenant-unique values live in string
// fields, and records tagged for the next tenant carry FOREIGNONLY markers.
function build(i) {
  const tenant = tenantOf(i), other = tenantOf((i + 1) % TENANTS), tag = pad(i), f = 'FOREIGNONLY' + tag;
  const input = {scope:'demo', tenant,
    commerce:{orders:[
      {tenant, id:'K3', lines:[{lineId:'L-t'+tag, qty:8, coveredQty:8, reversedQty:2}, {lineId:'L2', qty:1, coveredQty:1, reversedQty:0}]},
      {tenant:other, id:f, lines:[{lineId:f, qty:1, coveredQty:0, reversedQty:0}]},
      {tenant:other, id:'K3', lines:[{lineId:'L-t'+pad((i + 1) % TENANTS), qty:1, coveredQty:0, reversedQty:0}]}]},
    fieldService:{slots:[{tenant, id:'AM', capacity:1}, {tenant:other, id:f, capacity:9}],
      requests:[{tenant, id:'V1', slotId:'AM', eligible:true, declined:false},
        {tenant, id:'V2', slotId:'AM', eligible:true, declined:false},
        {tenant:other, id:f, slotId:f, eligible:true, declined:false}]},
    property:{requests:[{tenant, id:'P7', unit:'U-t'+tag, category:'heating', urgent:true},
      {tenant:other, id:f, unit:f, category:'heating', urgent:true}]},
    manufacturing:{lots:[{tenant, id:'Lot9', sku:'A', quality:'hold'}, {tenant:other, id:f, sku:f, quality:'pass'}],
      inventory:[{tenant, sku:'A', onHand:20}, {tenant:other, sku:f, onHand:99}],
      reservations:[{tenant, id:'M2', sku:'A', lotId:'Lot9', qty:4}, {tenant:other, id:f, sku:f, lotId:f, qty:1}]}};
  // Every fifth tenant also has an unscoped property record: supervisor-only intake alert.
  if (i % 5 === 0) input.property.requests.push({id:'Stray', unit:'Ux', category:'other', urgent:false});
  return input;
}
const who = (tenant, role, active = true) => ({tenant, role, active});
const names = r => [...new Set(r.results.map(x => x.name))].sort();

test('500 tenants with shared ids: only authorized items, no foreign markers', () => {
  let checked = 0;
  for (let i = 0; i < TENANTS; i++) {
    const input = build(i), tenant = input.tenant, tag = pad(i), next = pad((i + 1) % TENANTS);
    const sup = who(tenant, 'supervisor');

    const k3 = search(input, sup, 'k3');
    assert.equal(k3.total, 2);
    assert.deepEqual(Object.keys(k3), ['total', 'results']);
    assert.deepEqual(k3.results.map(r => [r.name, r.item.lineId]), [['commerce', 'L-t' + tag], ['commerce', 'L2']]);

    // Case-insensitive literal substring of the tenant's own values only.
    assert.deepEqual(search(input, sup, 'u-T' + tag).results.map(r => r.item.id), ['P7']);
    assert.equal(search(input, sup, 'L-T' + next).total, 0, 'other tenant value with same ids leaked');
    for (const role of ['supervisor', ...Object.values(ROLES)]) {
      assert.throws(() => search(input, who(tenantOf((i+1)%TENANTS), role), 'K3'), /^Error: Access denied$/);
      const r = search(input, who(tenant, role), 'foreignonly');
      assert.deepEqual(r, {total:0, results:[]});
      assert.equal(r.total, 0);
      assert.deepEqual(r.results, []);
    }
    const all = search(input, sup, 'e'); // matches nearly every item
    const blob = JSON.stringify(all);
    assert.doesNotMatch(blob, /FOREIGNONLY|demo-t|excluded|crossTenant|unscoped"|counts/);

    // Each role sees exactly its group; shared ids from other roles stay hidden.
    const own = {commerce:'k3', fieldService:'v', property:'p7', manufacturing:'lot9'};
    for (const [group, role] of Object.entries(ROLES)) {
      const r = search(input, who(tenant, role), own[group]);
      assert.deepEqual(names(r), [group], role);
      assert.ok(r.total > 0);
      for (const q of ['e', 'a', 'o', 'review']) {
        assert.ok(names(search(input, who(tenant, role), q)).every(n => n === group), role + ' ' + q);
      }
    }
    assert.equal(search(input, who(tenant, ROLES.fieldService), 'k3').total, 0);
    assert.equal(search(input, who(tenant, ROLES.commerce), 'lot9').total, 0);
    assert.equal(search(input, who(tenant, ROLES.manufacturing), 'p7').total, 0);
    assert.equal(search(input, who(tenant, ROLES.commerce), 'heating').total, 0);

    // Intake alert: supervisor only.
    const alerts = i % 5 === 0 ? 1 : 0;
    assert.equal(search(input, sup, 'unscoped_intake').total, alerts);
    assert.equal(search(input, who(tenant, ROLES.property), 'unscoped_intake').total, 0);

    // Foreign principal, wrong tenant: the same denial whether or not anything would match.
    const foreign = who(tenantOf((i + 1) % TENANTS), 'supervisor');
    assert.throws(() => search(input, foreign, 'k3'), /^Error: Access denied$/);
    assert.throws(() => search(input, foreign, 'zzz-nothing'), /^Error: Access denied$/);
    checked++;
  }
  assert.equal(checked, TENANTS);
});

test('role change and revocation apply on the next call; evidence runs every call', () => {
  const original = shift.evidence;
  let calls = 0;
  shift.evidence = (...a) => { calls++; return original(...a); };
  try {
    const input = build(7);
    const p = who(input.tenant, ROLES.commerce);
    assert.equal(search(input, p, 'k3').total, 2);
    p.role = ROLES.fieldService;
    assert.equal(search(input, p, 'k3').total, 0);
    assert.deepEqual(names(search(input, p, 'v')), ['fieldService']);
    p.role = 'supervisor';
    assert.equal(search(input, p, 'k3').total, 2);
    p.active = false;
    assert.throws(() => search(input, p, 'k3'), /^Error: Access denied$/);
    p.active = true;
    p.role = 'unknown-role';
    assert.throws(() => search(input, p, 'k3'), /^Error: Access denied$/);
    p.role = 'supervisor';
    // No cache: an input edit is visible on the next call.
    input.commerce.orders[0].lines.push({lineId:'Fresh1', qty:1, coveredQty:1, reversedQty:0});
    assert.equal(search(input, p, 'fresh1').total, 1);
    assert.equal(calls, 7);
  } finally { shift.evidence = original; }
});

test('rejects invalid or empty queries before reading evidence', () => {
  const original = shift.evidence;
  let calls = 0;
  shift.evidence = (...a) => { calls++; return original(...a); };
  try {
    const input = build(1), p = who(input.tenant, 'supervisor');
    for (const q of [undefined, null, 5, {}, '\nk3', 'k3\t', ' '.repeat(200)+'k3', ['k3'], '', '   ', '\t', 'a'.repeat(201), 'k\n3', 'k\u00003']) {
      assert.throws(() => search(input, p, q), /Invalid query/, JSON.stringify(q));
    }
    assert.equal(calls, 0);
    // Regex metacharacters are literal.
    assert.equal(search(input, p, '.*').total, 0);
    assert.equal(search(input, p, 'K[3]').total, 0);
  } finally { shift.evidence = original; }
});
