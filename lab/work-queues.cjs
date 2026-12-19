'use strict';

/*
 * Synthetic work queues (lab, offline, no dependencies).
 *
 * buildQueues(input) -> deeply frozen { scope, tenant, queues }
 *
 * Compact synthetic input shape (every section and list is optional):
 * {
 *   scope: 'demo',                       // required, exactly 'demo'
 *   tenant: 'demo-acme',                 // required, /^demo-[a-z0-9][a-z0-9-]{0,30}$/
 *   commerce: {
 *     orders: [{ id, tenant, lines: [{ lineId, qty, coveredQty, reversedQty }] }]
 *   },
 *   fieldService: {
 *     slots:    [{ id, tenant, capacity }],                    // shared shift slot capacity
 *     requests: [{ id, tenant, slotId, eligible, declined }]   // booked in input order
 *   },
 *   property: {
 *     requests: [{ id, tenant, unit, category, urgent }]       // access fields are ignored
 *   },
 *   manufacturing: {
 *     lots:         [{ id, tenant, sku, onHand?, quality: 'pass' | 'hold' | 'fail' }],
 *     inventory:    [{ sku, tenant, onHand }],                 // shared across reservations
 *     reservations: [{ id, tenant, sku, lotId, qty }]          // allocated in input order
 *   }
 * }
 *
 * Shape errors (wrong scope or tenant, unknown keys, non-array lists, lists over
 * MAX_RECORDS) throw. Record-level problems never throw: they become REVIEW items,
 * or URGENT items in the property queue. Records whose tenant differs from the
 * requested tenant are dropped before any rule runs and only counted, so their
 * ids, values and capacity never reach the output or influence other records.
 */

const MAX_RECORDS = 500;
const MAX_PAGES = 200;
const TENANT_RE = /^demo-[a-z0-9][a-z0-9-]{0,30}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const SECTION_LISTS = Object.freeze({
  commerce: Object.freeze(['orders']),
  fieldService: Object.freeze(['slots', 'requests']),
  property: Object.freeze(['requests']),
  manufacturing: Object.freeze(['lots', 'inventory', 'reservations'])
});
const TOP_KEYS = Object.freeze(['scope', 'tenant', ...Object.keys(SECTION_LISTS)]);
const PROPERTY_CATEGORIES = Object.freeze(
  new Set(['plumbing', 'electrical', 'heating', 'appliance', 'structural', 'pest', 'other'])
);
const ROLES = Object.freeze({
  commerce: 'commerce-case-analyst',
  fieldService: 'field-dispatcher',
  property: 'property-coordinator',
  manufacturing: 'quality-planner'
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const get = (o, k) => isObj(o) ? Object.getOwnPropertyDescriptor(o, k)?.value : undefined;
const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPositive = (v) => Number.isSafeInteger(v) && v > 0;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function validateTop(input) {
  if (!isObj(input)) throw new TypeError('input must be a plain object');
  for (const key of Object.keys(input)) {
    if (!TOP_KEYS.includes(key)) throw new TypeError(`unsupported input field: ${key}`);
  }
  if (get(input, 'scope') !== 'demo') throw new RangeError('scope must be "demo"');
  const tenant = get(input, 'tenant');
  if (typeof tenant !== 'string' || !TENANT_RE.test(tenant)) {
    throw new RangeError('tenant must be a demo tenant such as "demo-acme"');
  }
  return tenant;
}

function readList(input, section, key) {
  const sec = get(input, section);
  if (sec === undefined) return [];
  if (!isObj(sec)) throw new TypeError(`${section} must be an object`);
  for (const k of Object.keys(sec)) {
    if (!SECTION_LISTS[section].includes(k)) throw new TypeError(`unsupported field: ${section}.${k}`);
  }
  const list = get(sec, key);
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new TypeError(`${section}.${key} must be an array`);

  return list;
}

// Splits a list into the requested tenant's records and counts everything else.
function scopeList(list, tenant, excluded, limit) {
  const mine = [];
  for (const record of list) {
    const t = get(record, 'tenant');
    if (typeof t !== 'string' || !TENANT_RE.test(t)) excluded.unscoped += 1;
    else if (t !== tenant) excluded.crossTenant += 1;
    else mine.push(record);
    if (mine.length + excluded.unscoped > limit) throw new RangeError('Scoped record limit exceeded');
  }
  return mine;
}

function countDecisions(items) {
  const counts = {};
  for (const item of items) counts[item.decision] = (counts[item.decision] || 0) + 1;
  const sorted = {};
  for (const key of Object.keys(counts).sort()) sorted[key] = counts[key];
  return sorted;
}

// Tracks ids seen in a list; ids appearing more than once are all ambiguous.
function duplicateIds(records, key) {
  const seen = new Map();
  for (const r of records) {
    const id = get(r, key);
    if (isId(id)) seen.set(id, (seen.get(id) || 0) + 1);
  }
  const dup = new Set();
  for (const [id, n] of seen) if (n > 1) dup.add(id);
  return dup;
}

/* ---------------- commerce: line-level case coverage and reversals ---------------- */

function commerceLine(orderId, line, dupLines) {
  const lineId = get(line, 'lineId');
  if (!isId(lineId)) return { orderId, lineId: null, decision: 'REVIEW', reason: 'MALFORMED_LINE' };
  const base = { orderId, lineId };
  if (dupLines.has(lineId)) return { ...base, decision: 'REVIEW', reason: 'DUPLICATE_LINE' };
  const qty = get(line, 'qty');
  const covered = get(line, 'coveredQty');
  const reversed = get(line, 'reversedQty');
  if (!isPositive(qty) || !isCount(covered) || !isCount(reversed)) {
    return { ...base, decision: 'REVIEW', reason: 'MALFORMED_LINE' };
  }
  if (covered > qty) return { ...base, decision: 'REVIEW', reason: 'OVER_COVERED' };
  if (reversed > covered) return { ...base, decision: 'REVIEW', reason: 'REVERSAL_EXCEEDS_COVERAGE' };
  const uncoveredQty = qty - (covered - reversed);
  if (uncoveredQty === 0) return { ...base, decision: 'CLEAR', reason: 'COVERED' };
  return {
    ...base,
    decision: 'ACTION',
    reason: reversed > 0 ? 'REVERSED_UNCOVERED' : 'UNCOVERED',
    uncoveredQty
  };
}

function commerceQueue(orders) {
  const items = [];
  const dupOrders = duplicateIds(orders, 'id');
  for (const order of orders) {
    const orderId = get(order, 'id');
    if (!isId(orderId)) {
      items.push({ orderId: null, lineId: null, decision: 'REVIEW', reason: 'MALFORMED_ORDER' });
      continue;
    }
    if (dupOrders.has(orderId)) {
      items.push({ orderId, lineId: null, decision: 'REVIEW', reason: 'DUPLICATE_ORDER' });
      continue;
    }
    const lines = get(order, 'lines');
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_RECORDS) {
      items.push({ orderId, lineId: null, decision: 'REVIEW', reason: 'MALFORMED_ORDER' });
      continue;
    }
    if (lines.some(line => isObj(line) && own(line,'tenant') && get(line,'tenant') !== get(order,'tenant'))) {
      items.push({orderId,lineId:null,decision:'REVIEW',reason:'LINE_SCOPE_MISMATCH'});
      continue;
    }
    const dupLines = duplicateIds(lines, 'lineId');
    for (const line of lines) items.push(commerceLine(orderId, line, dupLines));
  }
  return { items };
}

/* ---------------- field service: shared shift slots, decline and eligibility ---------------- */

function fieldServiceQueue(slots, requests) {
  const dupSlots = duplicateIds(slots, 'id');
  const slotState = new Map();
  const badSlots = new Set(dupSlots);
  for (const slot of slots) {
    const id = get(slot, 'id');
    if (!isId(id) || dupSlots.has(id)) continue;
    const capacity = get(slot, 'capacity');
    const technician = get(slot, 'technicianId');
    const site = get(slot, 'siteId');
    const start = get(slot, 'startMinute');
    const end = get(slot, 'endMinute');
    const travel = get(slot, 'travelTo');
    const timed = ['technicianId','siteId','startMinute','endMinute','travelTo'].some(key => own(slot,key));
    if (!isCount(capacity) || (timed && (!isId(technician) || !isId(site) ||
      !isCount(start) || !isCount(end) || end <= start || (travel !== undefined && !isObj(travel))))) {
      badSlots.add(id);
      continue;
    }
    slotState.set(id, { capacity, booked: 0, timed, technician, site, start, end, travel });
  }

  const modes = new Set([...slotState.values()].map(slot => slot.timed));
  const mixedModes = modes.size > 1;
  const schedules = new Map();
  const items = [];
  const dupRequests = duplicateIds(requests, 'id');
  for (const request of requests) {
    const id = get(request, 'id');
    if (!isId(id)) {
      items.push({ id: null, slotId: null, decision: 'REVIEW', reason: 'MALFORMED_REQUEST' });
      continue;
    }
    if (dupRequests.has(id)) {
      items.push({ id, slotId: null, decision: 'REVIEW', reason: 'DUPLICATE_REQUEST' });
      continue;
    }
    const slotId = get(request, 'slotId');
    const eligible = get(request, 'eligible');
    const declined = get(request, 'declined');
    if (!isId(slotId) || typeof eligible !== 'boolean' || typeof declined !== 'boolean') {
      items.push({ id, slotId: null, decision: 'REVIEW', reason: 'MALFORMED_REQUEST' });
      continue;
    }
    const base = { id, slotId };
    if (declined) items.push({ ...base, decision: 'CLOSED', reason: 'DECLINED' });
    else if (!eligible) items.push({ ...base, decision: 'CLOSED', reason: 'INELIGIBLE' });
    else if (badSlots.has(slotId)) items.push({ ...base, decision: 'REVIEW', reason: 'AMBIGUOUS_SLOT' });
    else if (!slotState.has(slotId)) items.push({ ...base, decision: 'REVIEW', reason: 'UNKNOWN_SLOT' });
    else if (mixedModes) items.push({ ...base, decision: 'REVIEW', reason: 'MIXED_SLOT_MODES' });
    else {
      const state = slotState.get(slotId);
      if (state.booked >= state.capacity) {
        items.push({ ...base, decision: 'WAITLIST', reason: 'SLOT_FULL' });
      } else {
        if (state.timed) {
          const assigned = schedules.get(state.technician) ?? [];
          const position = assigned.findIndex(slot => slot.start > state.start);
          const index = position === -1 ? assigned.length : position;
          const legs = [[assigned[index - 1], state], [state, assigned[index]]]
            .filter(([from, to]) => from && to);
          const minutes = legs.map(([from, to]) => from.site === to.site ? 0 : get(from.travel, to.site));
          if (minutes.some(value => !isCount(value))) {
            items.push({ ...base, decision: 'REVIEW', reason: 'MISSING_TRAVEL_TIME' });
            continue;
          }
          if (legs.some(([from, to], i) => to.start - from.end < minutes[i])) {
            items.push({ ...base, decision: 'WAITLIST', reason: 'TRAVEL_CONFLICT' });
            continue;
          }
          assigned.splice(index, 0, state);
          schedules.set(state.technician, assigned);
        }
        state.booked += 1;
        items.push({ ...base, decision: 'BOOKED', reason: 'CAPACITY_AVAILABLE' });
      }
    }
  }

  const slotSummary = [];
  for (const [slotId, s] of slotState) {
    slotSummary.push({ slotId, capacity: s.capacity, booked: s.booked, remaining: s.capacity - s.booked });
  }
  return { items, slots: slotSummary };
}

/* ---------------- property: urgent fallback, access never inferred ---------------- */

function propertyQueue(requests) {
  const items = [];
  const dup = duplicateIds(requests, 'id');
  for (const request of requests) {
    const rawId = get(request, 'id');
    const id = isId(rawId) ? rawId : null;
    // Access is never derived from input (e.g. accessGranted, keyOnFile, entryPermitted).
    const access = 'NOT_INFERRED';
    if (id !== null && dup.has(id)) {
      items.push({ id, decision: 'URGENT', reason: 'DUPLICATE_FALLBACK', access });
      continue;
    }
    const unit = get(request, 'unit');
    const category = get(request, 'category');
    const urgent = get(request, 'urgent');
    const wellFormed = id !== null && isId(unit) && typeof category === 'string' &&
      PROPERTY_CATEGORIES.has(category) && typeof urgent === 'boolean';
    if (wellFormed && own(request,'dueAt') && (!Number.isSafeInteger(get(request,'dueAt')) ||
        !Number.isSafeInteger(get(request,'observedAt')) || get(request,'dueAt') < get(request,'observedAt'))) {
      items.push({id,decision:'URGENT',reason:'CHECK_DEADLINE',access});
    } else if (!wellFormed) {
      items.push({ id, decision: 'URGENT', reason: 'MALFORMED_FALLBACK', access });
    } else if (urgent) {
      items.push({ id, unit, category, decision: 'URGENT', reason: 'REPORTED_URGENT', access });
    } else {
      items.push({ id, unit, category, decision: 'ROUTINE', reason: 'REPORTED_ROUTINE', access });
    }
  }
  return { items };
}

/* ---------------- manufacturing: lot quality and shared inventory reservations ---------------- */

function manufacturingQueue(lots, inventory, reservations) {
  const dupLots = duplicateIds(lots, 'id');
  const lotState = new Map();
  const lotsPerSku = new Map();
  for (const lot of lots) {
    const id = get(lot, 'id');
    const sku = get(lot, 'sku');
    if (isId(sku)) lotsPerSku.set(sku, (lotsPerSku.get(sku) ?? 0) + 1);
    if (!isId(id) || dupLots.has(id)) continue;
    const quality = get(lot, 'quality');
    lotState.set(id, {
      sku: isId(sku) ? sku : null,
      onHand: get(lot, 'onHand'), reserved: 0,
      quality: quality === 'pass' || quality === 'hold' || quality === 'fail' ? quality : 'unknown'
    });
  }

  const dupSkus = duplicateIds(inventory, 'sku');
  const badSkus = new Set(dupSkus);
  const stock = new Map();
  for (const row of inventory) {
    const sku = get(row, 'sku');
    if (!isId(sku) || dupSkus.has(sku)) continue;
    const onHand = get(row, 'onHand');
    if (isCount(onHand)) stock.set(sku, { onHand, reserved: 0 });
    else badSkus.add(sku);
  }

  const items = [];
  const dupRes = duplicateIds(reservations, 'id');
  for (const res of reservations) {
    const id = get(res, 'id');
    if (!isId(id)) {
      items.push({ id: null, decision: 'REVIEW', reason: 'MALFORMED_RESERVATION' });
      continue;
    }
    if (dupRes.has(id)) {
      items.push({ id, decision: 'REVIEW', reason: 'DUPLICATE_RESERVATION' });
      continue;
    }
    const sku = get(res, 'sku');
    const lotId = get(res, 'lotId');
    const qty = get(res, 'qty');
    if (!isId(sku) || !isId(lotId) || !isPositive(qty)) {
      items.push({ id, decision: 'REVIEW', reason: 'MALFORMED_RESERVATION' });
      continue;
    }
    const base = { id, sku, lotId, qty };
    const lot = lotState.get(lotId);
    if (dupLots.has(lotId)) items.push({ ...base, decision: 'REVIEW', reason: 'AMBIGUOUS_LOT' });
    else if (!lot) items.push({ ...base, decision: 'REVIEW', reason: 'UNKNOWN_LOT' });
    else if (lot.sku !== sku) items.push({ ...base, decision: 'REVIEW', reason: 'SKU_MISMATCH' });
    else if (lot.quality === 'fail') items.push({ ...base, decision: 'BLOCKED', reason: 'QUALITY_FAIL' });
    else if (lot.quality === 'hold') items.push({ ...base, decision: 'HOLD', reason: 'QUALITY_HOLD' });
    else if (lot.quality !== 'pass') items.push({ ...base, decision: 'HOLD', reason: 'QUALITY_UNKNOWN' });
    else if (badSkus.has(sku)) items.push({ ...base, decision: 'REVIEW', reason: 'AMBIGUOUS_INVENTORY' });
    else if (!stock.has(sku)) items.push({ ...base, decision: 'REVIEW', reason: 'UNKNOWN_INVENTORY' });
    else {
      const s = stock.get(sku);
      const hasLotStock = isCount(lot.onHand);
      if (!hasLotStock && (lot.onHand !== undefined || lotsPerSku.get(sku) > 1)) {
        items.push({ ...base, decision: 'REVIEW', reason: 'UNKNOWN_LOT_INVENTORY' });
        continue;
      }
      const available = Math.min(s.onHand - s.reserved,
        hasLotStock ? lot.onHand - lot.reserved : Infinity);
      if (s.waiting) {
        items.push({ ...base, decision: 'HOLD', reason: 'EARLIER_SHORTAGE' });
      } else if (qty > available) {
        s.waiting = true;
        items.push({ ...base, decision: 'SHORT', reason: 'INSUFFICIENT_INVENTORY', shortQty: qty - available });
      } else {
        s.reserved += qty;
        lot.reserved += qty;
        items.push({ ...base, decision: 'RESERVED', reason: 'ALLOCATED' });
      }
    }
  }

  const inventorySummary = [];
  for (const [sku, s] of stock) {
    inventorySummary.push({ sku, onHand: s.onHand, reserved: s.reserved, remaining: s.onHand - s.reserved });
  }
  return { items, inventory: inventorySummary };
}

/* ---------------- entry point ---------------- */

function buildQueues(input) {
  const tenant = validateTop(input);
  return evaluateQueues(tenant, input, MAX_RECORDS);
}

// Synthetic batch only. Pages append records in input order, and definitions
// are supplied once. Validate the entire batch before evaluating shared state.
function buildPagedQueues(pages) {
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > MAX_PAGES) {
    throw new RangeError('Expected 1 to 200 synthetic pages');
  }
  const tenant = validateTop(pages[0]);
  const combined = {};
  for (const page of pages) {
    if (validateTop(page) !== tenant) throw new RangeError('Pages must use the same tenant');
    for (const [section, keys] of Object.entries(SECTION_LISTS)) {
      const merged = combined[section] ??= {};
      for (const key of keys) {
        const list = readList(page, section, key);
        if (list.length > MAX_RECORDS) throw new RangeError('Page record limit exceeded');
        (merged[key] ??= []).push(...list);
      }
    }
  }
  return evaluateQueues(tenant, combined, MAX_RECORDS * MAX_PAGES);
}

function evaluateQueues(tenant, input, limit) {
  const raw = {
    orders: readList(input, 'commerce', 'orders'),
    slots: readList(input, 'fieldService', 'slots'),
    fsRequests: readList(input, 'fieldService', 'requests'),
    propRequests: readList(input, 'property', 'requests'),
    lots: readList(input, 'manufacturing', 'lots'),
    inventory: readList(input, 'manufacturing', 'inventory'),
    reservations: readList(input, 'manufacturing', 'reservations')
  };
  const ex = {
    commerce: { crossTenant: 0, unscoped: 0 },
    fieldService: { crossTenant: 0, unscoped: 0 },
    property: { crossTenant: 0, unscoped: 0 },
    manufacturing: { crossTenant: 0, unscoped: 0 }
  };

  const built = {
    commerce: commerceQueue(scopeList(raw.orders, tenant, ex.commerce, limit)),
    fieldService: fieldServiceQueue(
      scopeList(raw.slots, tenant, ex.fieldService, limit),
      scopeList(raw.fsRequests, tenant, ex.fieldService, limit)
    ),
    property: propertyQueue(scopeList(raw.propRequests, tenant, ex.property, limit)),
    manufacturing: manufacturingQueue(
      scopeList(raw.lots, tenant, ex.manufacturing, limit),
      scopeList(raw.inventory, tenant, ex.manufacturing, limit),
      scopeList(raw.reservations, tenant, ex.manufacturing, limit)
    )
  };

  // A separate anonymous triage alert avoids guessing who owns unscoped data.
  if (ex.property.unscoped) built.property.intakeAlert = {
    decision:'URGENT',reason:'UNSCOPED_INTAKE',access:'NOT_INFERRED'
  };
  const queues = {};
  for (const name of Object.keys(ROLES)) {
    const q = built[name];
    queues[name] = { role: ROLES[name], ...q, counts: countDecisions(q.items), excluded: ex[name] };
  }
  return deepFreeze({ scope: 'demo', tenant, queues });
}

module.exports = Object.freeze({ buildQueues, buildPagedQueues, MAX_RECORDS });
