'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { buildQueues, buildPagedQueues, MAX_RECORDS } = require('../lab/work-queues.cjs');
const tenant = 'demo-pages';
const page = sections => ({ scope: 'demo', tenant, ...sections });

test('paged queues retain timed bookings and shortage state across the cap', () => {
  const slots = [
    { id: 'S1', tenant, capacity: 500, technicianId: 'T', siteId: 'A',
      startMinute: 0, endMinute: 20, travelTo: { B: 11 } },
    { id: 'S2', tenant, capacity: 1, technicianId: 'T', siteId: 'B',
      startMinute: 30, endMinute: 60 }
  ];
  const request = (id, slotId) => ({ id, tenant, slotId, eligible: true, declined: false });
  const reservation = (id, qty) => ({ id, tenant, sku: 'X', lotId: 'L', qty });
  const requests = Array.from({ length: MAX_RECORDS }, (_, i) => request('D' + i, 'S1'));
  const reservations = Array.from({ length: MAX_RECORDS }, (_, i) => reservation('R' + i, 1));
  const first = page({
    fieldService: { slots, requests },
    manufacturing: {
      inventory: [{ tenant, sku: 'X', onHand: MAX_RECORDS + 1 }],
      lots: [{ tenant, id: 'L', sku: 'X', onHand: MAX_RECORDS + 1, quality: 'pass' }],
      reservations
    }
  });
  const second = page({
    fieldService: { requests: [request('LATE', 'S2')] },
    manufacturing: { reservations: [reservation('BIG', 2), reservation('SMALL', 1)] }
  });
  const { fieldService, manufacturing } = buildPagedQueues([first, second]).queues;
  assert.deepEqual(fieldService.counts, { BOOKED: 1, WAITLIST: MAX_RECORDS });
  assert.equal(fieldService.items.at(-1).reason, 'TRAVEL_CONFLICT');
  assert.deepEqual(manufacturing.counts, { HOLD: 1, RESERVED: MAX_RECORDS, SHORT: 1 });
  assert.equal(manufacturing.items.at(-1).reason, 'EARLIER_SHORTAGE');
  assert.equal(manufacturing.inventory[0].remaining, 1);
});

test('paged queues preserve global duplicate handling and single-page parity', () => {
  const request = { id: 'R', tenant, unit: 'U', category: 'plumbing', urgent: false };
  const input = page({ property: { requests: [request] } });
  assert.deepEqual(buildPagedQueues([input]), buildQueues(input));
  const result = buildPagedQueues([input, input]);
  assert.deepEqual(result.queues.property.items.map(item => item.reason),
    ['DUPLICATE_FALLBACK', 'DUPLICATE_FALLBACK']);
  assert.throws(() => buildPagedQueues([input, { ...input, tenant: 'demo-other' }]), /same tenant/);
  assert.throws(() => buildPagedQueues([page({
    property: { requests: Array(MAX_RECORDS + 1).fill(request) }
  })]), /Page record limit/);
});
