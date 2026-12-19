'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildQueues, MAX_RECORDS } = require('../lab/work-queues.cjs');

const T = 'demo-a';
const zero = () => ({ crossTenant: 0, unscoped: 0 });

function freezeDeep(v) {
  if (v !== null && typeof v === 'object') {
    for (const k of Object.keys(v)) freezeDeep(v[k]);
    Object.freeze(v);
  }
  return v;
}

test('rejects inputs outside the demo scope or with an unsupported shape', () => {
  const ok = { scope: 'demo', tenant: T };
  assert.throws(() => buildQueues(null), TypeError);
  assert.throws(() => buildQueues([]), TypeError);
  assert.throws(() => buildQueues({ ...ok, scope: 'prod' }), RangeError);
  assert.throws(() => buildQueues({ tenant: T }), RangeError);
  assert.throws(() => buildQueues({ ...ok, tenant: 'acme' }), RangeError);
  assert.throws(() => buildQueues({ ...ok, tenant: 'demo-' }), RangeError);
  assert.throws(() => buildQueues({ ...ok, tenant: 'demo-A' }), RangeError);
  assert.throws(() => buildQueues({ ...ok, extra: 1 }), TypeError);
  assert.throws(() => buildQueues({ ...ok, commerce: [] }), TypeError);
  assert.throws(() => buildQueues({ ...ok, commerce: { cases: [] } }), TypeError);
  assert.throws(() => buildQueues({ ...ok, property: { requests: {} } }), TypeError);
  assert.throws(
    () => buildQueues({ ...ok, property: { requests: new Array(MAX_RECORDS + 1).fill(null) } }),
    RangeError
  );
  assert.throws(
    () => buildQueues(JSON.parse('{"scope":"demo","tenant":"demo-a","__proto__":{"polluted":true}}')),
    TypeError
  );
  assert.equal({}.polluted, undefined);
});

test('empty demo input yields four empty frozen role queues', () => {
  const out = buildQueues({ scope: 'demo', tenant: T });
  assert.deepEqual(out, {
    scope: 'demo',
    tenant: T,
    queues: {
      commerce: { role: 'commerce-case-analyst', items: [], counts: {}, excluded: zero() },
      fieldService: { role: 'field-dispatcher', items: [], slots: [], counts: {}, excluded: zero() },
      property: { role: 'property-coordinator', items: [], counts: {}, excluded: zero() },
      manufacturing: { role: 'quality-planner', items: [], inventory: [], counts: {}, excluded: zero() }
    }
  });
  assert.ok(Object.isFrozen(out));
  assert.ok(Object.isFrozen(out.queues));
  assert.ok(Object.isFrozen(out.queues.fieldService.slots));
});

test('commerce classifies each line for coverage and reversals', () => {
  const line = (lineId, qty, coveredQty, reversedQty) => ({ lineId, qty, coveredQty, reversedQty });
  const out = buildQueues({
    scope: 'demo',
    tenant: T,
    commerce: {
      orders: [
        {
          id: 'o1',
          tenant: T,
          lines: [
            line('l1', 3, 3, 0),
            line('l2', 3, 2, 0),
            line('l3', 2, 2, 1),
            line('l4', 2, 3, 0),
            line('l5', 2, 1, 2),
            line('l6', 0, 0, 0),
            line('l7', 1.5, 1, 0),
            { qty: 1, coveredQty: 1, reversedQty: 0 }
          ]
        },
        { id: 'o2', tenant: T, lines: [line('x', 1, 1, 0), line('x', 1, 0, 0)] },
        { id: 'o3', tenant: T, lines: [] },
        { id: 'o4', tenant: T, lines: [line('a', 1, 1, 0)] },
        { id: 'o4', tenant: T, lines: [line('b', 1, 1, 0)] },
        { id: '', tenant: T, lines: [line('c', 1, 1, 0)] }
      ]
    }
  });
  const q = out.queues.commerce;
  assert.deepEqual(q.items, [
    { orderId: 'o1', lineId: 'l1', decision: 'CLEAR', reason: 'COVERED' },
    { orderId: 'o1', lineId: 'l2', decision: 'ACTION', reason: 'UNCOVERED', uncoveredQty: 1 },
    { orderId: 'o1', lineId: 'l3', decision: 'ACTION', reason: 'REVERSED_UNCOVERED', uncoveredQty: 1 },
    { orderId: 'o1', lineId: 'l4', decision: 'REVIEW', reason: 'OVER_COVERED' },
    { orderId: 'o1', lineId: 'l5', decision: 'REVIEW', reason: 'REVERSAL_EXCEEDS_COVERAGE' },
    { orderId: 'o1', lineId: 'l6', decision: 'REVIEW', reason: 'MALFORMED_LINE' },
    { orderId: 'o1', lineId: 'l7', decision: 'REVIEW', reason: 'MALFORMED_LINE' },
    { orderId: 'o1', lineId: null, decision: 'REVIEW', reason: 'MALFORMED_LINE' },
    { orderId: 'o2', lineId: 'x', decision: 'REVIEW', reason: 'DUPLICATE_LINE' },
    { orderId: 'o2', lineId: 'x', decision: 'REVIEW', reason: 'DUPLICATE_LINE' },
    { orderId: 'o3', lineId: null, decision: 'REVIEW', reason: 'MALFORMED_ORDER' },
    { orderId: 'o4', lineId: null, decision: 'REVIEW', reason: 'DUPLICATE_ORDER' },
    { orderId: 'o4', lineId: null, decision: 'REVIEW', reason: 'DUPLICATE_ORDER' },
    { orderId: null, lineId: null, decision: 'REVIEW', reason: 'MALFORMED_ORDER' }
  ]);
  assert.deepEqual(q.counts, { ACTION: 2, CLEAR: 1, REVIEW: 11 });
});

test('field service books shared shift slots in order and honours decline and eligibility', () => {
  const req = (id, slotId, eligible = true, declined = false) => ({ id, tenant: T, slotId, eligible, declined });
  const out = buildQueues({
    scope: 'demo',
    tenant: T,
    fieldService: {
      slots: [
        { id: 's1', tenant: T, capacity: 2 },
        { id: 's2', tenant: T, capacity: 0 },
        { id: 's3', tenant: T, capacity: 5 },
        { id: 's3', tenant: T, capacity: 5 },
        { id: 's4', tenant: T, capacity: -1 }
      ],
      requests: [
        req('r1', 's1'),
        req('r2', 's1', true, true),
        req('r3', 's1', false),
        req('r4', 's1'),
        req('r5', 's1'),
        req('r6', 's2'),
        req('r7', 's3'),
        req('r8', 's4'),
        req('r9', 's9'),
        { id: 'r10', tenant: T, slotId: 's1', eligible: 'yes', declined: false },
        req('r11', 's1', false, true)
      ]
    }
  });
  const q = out.queues.fieldService;
  assert.deepEqual(q.items, [
    { id: 'r1', slotId: 's1', decision: 'BOOKED', reason: 'CAPACITY_AVAILABLE' },
    { id: 'r2', slotId: 's1', decision: 'CLOSED', reason: 'DECLINED' },
    { id: 'r3', slotId: 's1', decision: 'CLOSED', reason: 'INELIGIBLE' },
    { id: 'r4', slotId: 's1', decision: 'BOOKED', reason: 'CAPACITY_AVAILABLE' },
    { id: 'r5', slotId: 's1', decision: 'WAITLIST', reason: 'SLOT_FULL' },
    { id: 'r6', slotId: 's2', decision: 'WAITLIST', reason: 'SLOT_FULL' },
    { id: 'r7', slotId: 's3', decision: 'REVIEW', reason: 'AMBIGUOUS_SLOT' },
    { id: 'r8', slotId: 's4', decision: 'REVIEW', reason: 'AMBIGUOUS_SLOT' },
    { id: 'r9', slotId: 's9', decision: 'REVIEW', reason: 'UNKNOWN_SLOT' },
    { id: 'r10', slotId: null, decision: 'REVIEW', reason: 'MALFORMED_REQUEST' },
    { id: 'r11', slotId: 's1', decision: 'CLOSED', reason: 'DECLINED' }
  ]);
  assert.deepEqual(q.slots, [
    { slotId: 's1', capacity: 2, booked: 2, remaining: 0 },
    { slotId: 's2', capacity: 0, booked: 0, remaining: 0 }
  ]);
  assert.deepEqual(q.counts, { BOOKED: 2, CLOSED: 3, REVIEW: 4, WAITLIST: 2 });
});

test('property falls back to urgent on malformed input and never infers access', () => {
  const out = buildQueues({
    scope: 'demo',
    tenant: T,
    property: {
      requests: [
        { id: 'p1', tenant: T, unit: 'u-101', category: 'plumbing', urgent: true },
        { id: 'p2', tenant: T, unit: 'u-102', category: 'pest', urgent: false, accessGranted: true, keyOnFile: true },
        { id: 'p3', tenant: T, unit: 'u-103', category: 'fire', urgent: false },
        { id: 'p4', tenant: T, unit: 'u-104', category: 'heating', urgent: 'no' },
        { id: 'p5', tenant: T, category: 'heating', urgent: false },
        { tenant: T, unit: 'u-106', category: 'heating', urgent: false },
        { id: 'p7', tenant: T, unit: 'u-107', category: 'other', urgent: false },
        { id: 'p7', tenant: T, unit: 'u-107', category: 'other', urgent: false },
        null
      ]
    }
  });
  const q = out.queues.property;
  const A = 'NOT_INFERRED';
  assert.deepEqual(q.items, [
    { id: 'p1', unit: 'u-101', category: 'plumbing', decision: 'URGENT', reason: 'REPORTED_URGENT', access: A },
    { id: 'p2', unit: 'u-102', category: 'pest', decision: 'ROUTINE', reason: 'REPORTED_ROUTINE', access: A },
    { id: 'p3', decision: 'URGENT', reason: 'MALFORMED_FALLBACK', access: A },
    { id: 'p4', decision: 'URGENT', reason: 'MALFORMED_FALLBACK', access: A },
    { id: 'p5', decision: 'URGENT', reason: 'MALFORMED_FALLBACK', access: A },
    { id: null, decision: 'URGENT', reason: 'MALFORMED_FALLBACK', access: A },
    { id: 'p7', decision: 'URGENT', reason: 'DUPLICATE_FALLBACK', access: A },
    { id: 'p7', decision: 'URGENT', reason: 'DUPLICATE_FALLBACK', access: A }
  ]);
  assert.deepEqual(q.counts, { ROUTINE: 1, URGENT: 7 });
  assert.deepEqual(q.excluded, { crossTenant: 0, unscoped: 1 });
  assert.ok(q.items.every((i) => i.access === A && !('accessGranted' in i) && !('keyOnFile' in i)));
});

test('manufacturing gates reservations on lot quality and shared inventory', () => {
  const lot = (id, sku, quality) => ({ id, tenant: T, sku, quality });
  const res = (id, sku, lotId, qty) => ({ id, tenant: T, sku, lotId, qty });
  const out = buildQueues({
    scope: 'demo',
    tenant: T,
    manufacturing: {
      lots: [
        {...lot('L1', 'A', 'pass'), onHand: 5},
        lot('L2', 'A', 'hold'),
        lot('L3', 'A', 'fail'),
        lot('L4', 'A', 'maybe'),
        lot('L5', 'B', 'pass'),
        lot('L6', 'C', 'pass'),
        lot('L7', 'D', 'pass'),
        lot('L8', 'B', 'pass'),
        lot('L8', 'B', 'pass')
      ],
      inventory: [
        { sku: 'A', tenant: T, onHand: 5 },
        { sku: 'B', tenant: T, onHand: 1 },
        { sku: 'C', tenant: T, onHand: 4 },
        { sku: 'C', tenant: T, onHand: 4 }
      ],
      reservations: [
        res('m1', 'A', 'L1', 3),
        res('m2', 'A', 'L1', 3),
        res('m3', 'A', 'L1', 2),
        res('m4', 'A', 'L2', 1),
        res('m5', 'A', 'L3', 1),
        res('m6', 'A', 'L4', 1),
        res('m7', 'A', 'L5', 1),
        res('m8', 'C', 'L6', 1),
        res('m9', 'B', 'L9', 1),
        res('m10', 'B', 'L5', 0),
        res('m11', 'D', 'L7', 1),
        res('m12', 'B', 'L8', 1),
        res('m13', 'B', 'L5', 1),
        res('m13', 'B', 'L5', 1)
      ]
    }
  });
  const q = out.queues.manufacturing;
  const b = (id, sku, lotId, qty) => ({ id, sku, lotId, qty });
  assert.deepEqual(q.items, [
    { ...b('m1', 'A', 'L1', 3), decision: 'RESERVED', reason: 'ALLOCATED' },
    { ...b('m2', 'A', 'L1', 3), decision: 'SHORT', reason: 'INSUFFICIENT_INVENTORY', shortQty: 1 },
    { ...b('m3', 'A', 'L1', 2), decision: 'HOLD', reason: 'EARLIER_SHORTAGE' },
    { ...b('m4', 'A', 'L2', 1), decision: 'HOLD', reason: 'QUALITY_HOLD' },
    { ...b('m5', 'A', 'L3', 1), decision: 'BLOCKED', reason: 'QUALITY_FAIL' },
    { ...b('m6', 'A', 'L4', 1), decision: 'HOLD', reason: 'QUALITY_UNKNOWN' },
    { ...b('m7', 'A', 'L5', 1), decision: 'REVIEW', reason: 'SKU_MISMATCH' },
    { ...b('m8', 'C', 'L6', 1), decision: 'REVIEW', reason: 'AMBIGUOUS_INVENTORY' },
    { ...b('m9', 'B', 'L9', 1), decision: 'REVIEW', reason: 'UNKNOWN_LOT' },
    { id: 'm10', decision: 'REVIEW', reason: 'MALFORMED_RESERVATION' },
    { ...b('m11', 'D', 'L7', 1), decision: 'REVIEW', reason: 'UNKNOWN_INVENTORY' },
    { ...b('m12', 'B', 'L8', 1), decision: 'REVIEW', reason: 'AMBIGUOUS_LOT' },
    { id: 'm13', decision: 'REVIEW', reason: 'DUPLICATE_RESERVATION' },
    { id: 'm13', decision: 'REVIEW', reason: 'DUPLICATE_RESERVATION' }
  ]);
  assert.deepEqual(q.inventory, [
    { sku: 'A', onHand: 5, reserved: 3, remaining: 2 },
    { sku: 'B', onHand: 1, reserved: 0, remaining: 1 }
  ]);
  assert.deepEqual(q.counts, { BLOCKED: 1, HOLD: 3, RESERVED: 1, REVIEW: 8, SHORT: 1 });
});

test('records from other tenants are counted but never read, shown or shared', () => {
  const F = 'demo-b';
  const out = buildQueues({
    scope: 'demo',
    tenant: T,
    commerce: {
      orders: [
        { id: 'secret-order', tenant: F, lines: [{ lineId: 'secret-line', qty: 1, coveredQty: 0, reversedQty: 0 }] },
        { id: 'o1', lines: [] },
        { id: 'o2', tenant: T, lines: [{ lineId: 'l1', qty: 1, coveredQty: 1, reversedQty: 0 }] }
      ]
    },
    fieldService: {
      slots: [{ id: 's1', tenant: T, capacity: 1 }, { id: 's1', tenant: F, capacity: 10 }],
      requests: [
        { id: 'r1', tenant: T, slotId: 's1', eligible: true, declined: false },
        { id: 'secret-req', tenant: F, slotId: 's1', eligible: true, declined: false },
        { id: 'r2', tenant: T, slotId: 's1', eligible: true, declined: false }
      ]
    },
    property: {
      requests: [{ id: 'secret-prop', tenant: F, unit: 'secret-unit', category: 'other', urgent: true }]
    },
    manufacturing: {
      lots: [{ id: 'lot-x', tenant: F, sku: 'A', quality: 'pass' }],
      inventory: [{ sku: 'A', tenant: F, onHand: 100 }],
      reservations: [{ id: 'm1', tenant: T, sku: 'A', lotId: 'lot-x', qty: 1 }]
    }
  });
  const q = out.queues;
  assert.deepEqual(q.commerce.items, [{ orderId: 'o2', lineId: 'l1', decision: 'CLEAR', reason: 'COVERED' }]);
  assert.deepEqual(q.commerce.excluded, { crossTenant: 1, unscoped: 1 });
  assert.deepEqual(q.fieldService.items.map((i) => i.decision), ['BOOKED', 'WAITLIST']);
  assert.deepEqual(q.fieldService.slots, [{ slotId: 's1', capacity: 1, booked: 1, remaining: 0 }]);
  assert.deepEqual(q.fieldService.excluded, { crossTenant: 2, unscoped: 0 });
  assert.deepEqual(q.property.items, []);
  assert.deepEqual(q.property.excluded, { crossTenant: 1, unscoped: 0 });
  assert.deepEqual(q.manufacturing.items, [
    { id: 'm1', sku: 'A', lotId: 'lot-x', qty: 1, decision: 'REVIEW', reason: 'UNKNOWN_LOT' }
  ]);
  assert.deepEqual(q.manufacturing.inventory, []);
  assert.deepEqual(q.manufacturing.excluded, { crossTenant: 2, unscoped: 0 });
  const text = JSON.stringify(out);
  for (const leak of [F, 'secret-order', 'secret-line', 'secret-req', 'secret-prop', 'secret-unit', '100', '10']) {
    assert.equal(text.includes(leak), false, `output leaked ${leak}`);
  }
});

test('output is deterministic, deeply read-only and leaves frozen input untouched', () => {
  const input = freezeDeep({
    scope: 'demo',
    tenant: T,
    commerce: { orders: [{ id: 'o1', tenant: T, lines: [{ lineId: 'l1', qty: 2, coveredQty: 1, reversedQty: 0 }] }] },
    fieldService: {
      slots: [{ id: 's1', tenant: T, capacity: 1 }],
      requests: [{ id: 'r1', tenant: T, slotId: 's1', eligible: true, declined: false }]
    },
    property: { requests: [{ id: 'p1', tenant: T, unit: 'u-1', category: 'other', urgent: false }] },
    manufacturing: {
      lots: [{ id: 'L1', tenant: T, sku: 'A', quality: 'pass' }],
      inventory: [{ sku: 'A', tenant: T, onHand: 2 }],
      reservations: [{ id: 'm1', tenant: T, sku: 'A', lotId: 'L1', qty: 2 }]
    }
  });
  const before = JSON.stringify(input);
  const first = buildQueues(input);
  const second = buildQueues(input);
  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  assert.equal(JSON.stringify(input), before);
  assert.equal(first.queues.manufacturing.inventory[0].remaining, 0);
  assert.equal(second.queues.manufacturing.inventory[0].remaining, 0);
  assert.equal(second.queues.fieldService.items[0].decision, 'BOOKED');
  for (const name of ['commerce', 'fieldService', 'property', 'manufacturing']) {
    const queue = first.queues[name];
    assert.ok(Object.isFrozen(queue));
    assert.ok(Object.isFrozen(queue.items));
    assert.ok(Object.isFrozen(queue.items[0]));
    assert.ok(Object.isFrozen(queue.counts));
    assert.ok(Object.isFrozen(queue.excluded));
  }
  assert.throws(() => { first.queues.commerce.items[0].decision = 'CLEAR'; }, TypeError);
  assert.throws(() => { first.queues.property.items.push({}); }, TypeError);
});

test('foreign volume, hidden scope and overdue items cannot bury urgent intake',()=>{
  const foreign={tenant:'demo-other',id:'foreign'};
  const {queues}=buildQueues({scope:'demo',tenant:T,
    commerce:{orders:[...Array(501).fill(foreign),{tenant:T,id:'K3',lines:[{...foreign,lineId:'secret'}]}]},
    property:{requests:[{urgent:true,id:'secret'},{tenant:T,id:'due',unit:'U1',category:'other',
      dueAt:1,observedAt:2,urgent:false}]}});
  assert.equal(queues.property.intakeAlert.decision,'URGENT');
  assert.equal(queues.property.items[0].reason,'CHECK_DEADLINE');
  assert.equal(queues.commerce.items[0].reason,'LINE_SCOPE_MISMATCH');
  assert(!JSON.stringify(queues).includes('secret'));
});

test('shift evidence matches authorized role and excludes foreign counts, even in downloads',()=>{
  const {sample,render,evidence}=require('../lab/shift.cjs');
  const input=sample(),actor={tenant:input.tenant,role:'property-coordinator',active:true};
  const html=render(input,actor,0);
  assert.match(html,/P7/);
  assert.doesNotMatch(html,/Lot9|excluded|crossTenant|manufacturing/);
  assert.equal(evidence(input,actor).groups.length,1);
  assert.throws(()=>evidence(input,{...actor,active:false}),/denied/);
  assert.throws(()=>evidence(input,{...actor,tenant:'demo-other'}),/denied/);
});

test('timed slots use directional travel evidence and allow exact arrival',()=>{
  const slots=[
    {id:'A',tenant:T,capacity:1,technicianId:'Tech',startMinute:540,endMinute:570,siteId:'East',travelTo:{West:20}},
    {id:'B',tenant:T,capacity:1,technicianId:'Tech',startMinute:580,endMinute:610,siteId:'West'}
  ];
  const requests=slots.map(slot=>({id:'R'+slot.id,tenant:T,slotId:slot.id,eligible:true,declined:false}));
  const run=()=>buildQueues({scope:'demo',tenant:T,fieldService:{slots,requests}}).queues.fieldService.items;
  assert.deepEqual(run().map(r=>r.decision),['BOOKED','WAITLIST']);
  slots[1].startMinute=590;
  assert.deepEqual(run().map(r=>r.decision),['BOOKED','BOOKED']);
  requests.reverse();
  assert.deepEqual(run().map(r=>r.decision),['BOOKED','BOOKED']);
  delete slots[0].travelTo;
  assert.equal(run()[1].reason,'MISSING_TRAVEL_TIME');
});

test('stock in another lot cannot cover a reservation for an empty lot',()=>{
  const lots=[
    {id:'Empty',tenant:T,sku:'A',quality:'pass',onHand:0},
    {id:'Full',tenant:T,sku:'A',quality:'pass',onHand:5}
  ];
  const input={scope:'demo',tenant:T,manufacturing:{lots,
    inventory:[{tenant:T,sku:'A',onHand:5}],
    reservations:[{id:'first',tenant:T,sku:'A',lotId:'Empty',qty:1},
      {id:'second',tenant:T,sku:'A',lotId:'Full',qty:1}]}};
  assert.deepEqual(buildQueues(input).queues.manufacturing.items.map(r=>r.decision),['SHORT','HOLD']);
  delete lots[0].onHand;
  assert.equal(buildQueues(input).queues.manufacturing.items[0].reason,'UNKNOWN_LOT_INVENTORY');
});

test('mixed timed and capacity-only slots require schedule review',()=>{
  const slots=[
    {id:'A',tenant:T,capacity:1,technicianId:'Tech',startMinute:540,endMinute:570,siteId:'East'},
    {id:'B',tenant:T,capacity:1}
  ];
  const requests=slots.map(slot=>({id:'R'+slot.id,tenant:T,slotId:slot.id,eligible:true,declined:false}));
  const queue=buildQueues({scope:'demo',tenant:T,fieldService:{slots,requests}}).queues.fieldService;
  assert.deepEqual(queue.items.map(r=>r.reason),['MIXED_SLOT_MODES','MIXED_SLOT_MODES']);
  assert.deepEqual(queue.slots.map(r=>r.booked),[0,0]);
});
