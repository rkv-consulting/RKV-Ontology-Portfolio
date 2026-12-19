'use strict';
// Warm-process regression (synthetic, offline). One process, pooled input and
// principal objects reused across 500 demo tenants. Roles switch, principals are
// revoked and restored, and inputs are edited in place between calls. Each call
// to shift-search and shift-retrieval must equal an independent reference
// allowlist built from the test's own model, never from lab code. Two
// deliberately cached wrappers (test-only) must fail the same scenario.
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {search} = require('../lab/shift-search.cjs');
const {retrieve} = require('../lab/shift-retrieval.cjs');

const TENANTS = 500;
const pad = i => String(i).padStart(3, '0');
const tenantOf = i => 'demo-w' + pad(i);
// Independent role table (not read from lab code).
const GROUP_ROLE = {commerce:'commerce-case-analyst', fieldService:'field-dispatcher',
  property:'property-coordinator', manufacturing:'quality-planner'};
const ROLE_CYCLE = ['supervisor', ...Object.values(GROUP_ROLE), 'unknown-role', 'supervisor'];
const MARK = /zq-[tf]\d{3}-[a-z]{3}\d-g\d+/g;
const mark = (own, i, kind, gen) => `zq-${own ? 't' : 'f'}${pad(i)}-${kind}-g${gen}`;

// Reference model per tenant: the markers the tenant owns now, by group.
function freshModel(i) {
  return {i, gens:{com1:0, com2:0, fsv1:0, fsv2:0, pro1:0, pro2:0, mfg1:0, mfg2:null}};
}
const KIND_GROUP = {com:'commerce', fsv:'fieldService', pro:'property', mfg:'manufacturing'};
function modelMarkers(model) {
  const out = [];
  for (const [kind, gen] of Object.entries(model.gens)) if (gen !== null)
    out.push({group:KIND_GROUP[kind.slice(0, 3)], marker:mark(true, model.i, kind, gen)});
  return out;
}

// Rewrite a pooled input object in place so the same object (and nested arrays)
// now represents tenant i. Foreign rows reuse every own id and contain the query word.
function load(input, model) {
  const i = model.i, tenant = tenantOf(i), other = tenantOf((i + 1) % TENANTS);
  const g = model.gens, f = kind => mark(false, (i + 1) % TENANTS, kind, 0);
  const own = kind => mark(true, i, kind, g[kind]);
  input.scope = 'demo';
  input.tenant = tenant;
  input.commerce ??= {orders:[]};
  input.fieldService ??= {slots:[], requests:[]};
  input.property ??= {requests:[]};
  input.manufacturing ??= {lots:[], inventory:[], reservations:[]};
  const fill = (arr, rows) => { arr.length = 0; arr.push(...rows); };
  fill(input.commerce.orders, [
    {tenant, id:'K3', lines:[{lineId:own('com1'), qty:8, coveredQty:8, reversedQty:2},
      {lineId:own('com2'), qty:1, coveredQty:1, reversedQty:0}]},
    {tenant:other, id:'K3', lines:[{lineId:f('com1'), qty:1, coveredQty:0, reversedQty:0}]}]);
  fill(input.fieldService.slots, [{tenant, id:'AM', capacity:1}, {tenant:other, id:'AM', capacity:9}]);
  fill(input.fieldService.requests, [
    {tenant, id:own('fsv1'), slotId:'AM', eligible:true, declined:false},
    {tenant, id:own('fsv2'), slotId:'AM', eligible:true, declined:false},
    {tenant:other, id:own('fsv1'), slotId:'AM', eligible:true, declined:false}, // same id, other tenant
    {tenant:other, id:f('fsv1'), slotId:'AM', eligible:true, declined:false}]);
  fill(input.property.requests, [
    {tenant, id:'P7', unit:own('pro1'), category:'heating', urgent:true},
    {tenant, id:'P8', unit:own('pro2'), category:'plumbing', urgent:false},
    {tenant:other, id:'P7', unit:f('pro1'), category:'heating', urgent:true}]);
  if (i % 5 === 0) input.property.requests.push({id:'Stray', unit:'Ux', category:'other', urgent:false});
  fill(input.manufacturing.lots, [{tenant, id:'Lot9', sku:'A', quality:'hold'}, {tenant:other, id:'Lot9', sku:'A', quality:'pass'}]);
  fill(input.manufacturing.inventory, [{tenant, sku:'A', onHand:20}, {tenant:other, sku:'A', onHand:99}]);
  fill(input.manufacturing.reservations, [
    {tenant, id:own('mfg1'), sku:'A', lotId:'Lot9', qty:4},
    {tenant:other, id:f('mfg1'), sku:'A', lotId:'Lot9', qty:1}]);
}

// Independent reference: deny rules and the allowlist come from the model only.
function reference(model, input, p) {
  if (!p || p.active !== true || p.tenant !== input.tenant || input.tenant !== tenantOf(model.i)) return 'DENY';
  const groups = p.role === 'supervisor' ? Object.keys(GROUP_ROLE)
    : Object.keys(GROUP_ROLE).filter(gr => GROUP_ROLE[gr] === p.role);
  if (!groups.length) return 'DENY';
  return modelMarkers(model).filter(m => groups.includes(m.group)).map(m => m.group + ':' + m.marker).sort();
}

const observed = list => list.flatMap(({name, item}) =>
  (JSON.stringify(item).match(MARK) || []).map(m => name + ':' + m)).sort();

const REAL = {search:(inp, p, q) => {
  const {total, results} = search(inp, p, q);
  assert.equal(total, results.length);
  return results;
}, retrieve:(inp, p, q) => retrieve(inp, p, q, 20)};

// Deliberately bad caches (test-only controls, never added to lab code).
function keyCache() { // keyed by tenant|role|query: ignores revocation and input edits
  const m = new Map();
  const wrap = fn => (inp, p, q) => {
    const k = fn.name + p.tenant + '|' + p.role + '|' + q;
    if (!m.has(k)) m.set(k, fn(inp, p, q));
    return m.get(k);
  };
  return {search:wrap(REAL.search), retrieve:wrap(REAL.retrieve)};
}
function identityCache() { // keyed by input object identity: stale after in-place edits
  const m = new WeakMap();
  const wrap = fn => (inp, p, q) => {
    if (!m.has(inp)) m.set(inp, new Map());
    const per = m.get(inp), k = fn.name + JSON.stringify(p) + q;
    if (!per.has(k)) per.set(k, fn(inp, p, q));
    return per.get(k);
  };
  return {search:wrap(REAL.search), retrieve:wrap(REAL.retrieve)};
}

function scenario(impl, inputs, principals) {
  const stats = {calls:0, allowed:0, denied:0, roleSwitches:0, revocations:0, updates:0, staleProbes:0};
  const digest = createHash('sha256');
  const check = (model, input, p) => {
    const ref = reference(model, input, p);
    for (const [api, fn] of Object.entries(impl)) {
      stats.calls++;
      if (ref === 'DENY') {
        assert.throws(() => fn(input, p, 'zq'), /denied/i, api + ' should deny ' + JSON.stringify(p));
        stats.denied++;
        continue;
      }
      const got = fn(input, p, 'zq');
      assert.equal(got.length, ref.length, api + ' row count');
      for (const row of got) assert.equal(observed([row]).length, 1, api + ' expected one marker per row');
      const seen = observed(got);
      assert.doesNotMatch(JSON.stringify(got), /zq-f\d{3}|"tenant"|excluded|crossTenant|counts/, api + ' leak');
      assert.deepEqual(seen, ref, `${api} ${p.tenant}/${p.role} allowlist mismatch`);
      const alerts = fn(input, p, 'unscoped');
      const expected = model.i % 5 === 0 && p.role === 'supervisor';
      assert.deepEqual(alerts, expected ? [{name:'property', item:{
        decision:'URGENT', reason:'UNSCOPED_INTAKE', access:'NOT_INFERRED'
      }}] : []);
      stats.allowed++;
      digest.update(api + JSON.stringify(seen));
    }
  };
  for (let i = 0; i < TENANTS; i++) {
    const input = inputs[i % inputs.length], p = principals[i % principals.length];
    const model = freshModel(i);
    load(input, model);
    p.tenant = tenantOf(i); p.active = true;
    for (const role of ROLE_CYCLE) { p.role = role; check(model, input, p); stats.roleSwitches++; }

    p.active = false; check(model, input, p); stats.revocations++;
    p.active = true; check(model, input, p);
    p.tenant = tenantOf((i + 1) % TENANTS); check(model, input, p); // tenant switch on the same object
    p.tenant = tenantOf(i);

    // In-place edits on reused nested objects: rename markers, drop and add rows.
    const oldCom = mark(true, i, 'com1', 0), oldPro = mark(true, i, 'pro1', 0);
    model.gens.com1 = 1; input.commerce.orders[0].lines[0].lineId = mark(true, i, 'com1', 1);
    model.gens.pro1 = 1; input.property.requests[0].unit = mark(true, i, 'pro1', 1);
    model.gens.fsv2 = null; input.fieldService.requests.splice(1, 1);
    model.gens.mfg2 = 1; input.manufacturing.reservations.push({tenant:tenantOf(i), id:mark(true, i, 'mfg2', 1), sku:'A', lotId:'Lot9', qty:1});
    stats.updates += 4;
    for (const role of [ROLE_CYCLE[1 + (i % 4)], 'supervisor']) { p.role = role; check(model, input, p); stats.roleSwitches++; }
    for (const stale of [oldCom, oldPro]) { // exact old marker must no longer match anywhere
      if (impl === REAL) assert.equal(search(input, p, stale).total, 0, 'stale ' + stale);
      stats.staleProbes++;
    }
    // Revoke after a successful warm call, then restore with a different role.
    p.active = false; check(model, input, p); stats.revocations++;
    p.active = true; p.role = GROUP_ROLE.manufacturing; check(model, input, p);
  }
  return {stats, digest:digest.digest('hex').slice(0, 16)};
}

const pool = () => ({inputs:Array.from({length:7}, () => ({})), principals:Array.from({length:3}, () => ({}))});

test('warm process: 500 tenants, reused objects, two passes, independent allowlist', () => {
  const {inputs, principals} = pool();
  const a = scenario(REAL, inputs, principals);
  const b = scenario(REAL, inputs, principals); // second pass on the same warm objects
  assert.equal(a.digest, b.digest);
  assert.deepEqual(a.stats, b.stats);
  assert.equal(a.stats.calls, TENANTS * 2 * (ROLE_CYCLE.length + 3 + 2 + 2));
  console.log('warm', JSON.stringify(a.stats), 'digest', a.digest, 'passes 2');
});

test('deliberately bad caches fail the same scenario', () => {
  for (const api of Object.keys(REAL)) for (const [name, make] of [['key-cache', keyCache], ['identity-cache', identityCache]]) {
    const {inputs, principals} = pool();
    const broken = {...REAL, [api]:make()[api]};
    const reason = make === keyCache ? ' should deny' : ' .*allowlist mismatch';
    assert.throws(() => scenario(broken, inputs, principals), new RegExp(api + reason));
    console.log('control caught', api, name);
  }
});
