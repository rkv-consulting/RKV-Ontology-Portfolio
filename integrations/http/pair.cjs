'use strict';
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {withReadBudget} = require('./transport.cjs');

// JSON-only, deterministic within this lab. The expected digest must come
// from an independently supplied control, never from the pages being checked.
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value, (_, obj) =>
    obj && typeof obj === 'object' && !Array.isArray(obj)
      ? Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]])) : obj)).digest('hex');
}
function check(ok, message) { if (!ok) throw Error(message); }
function date(value) {
  const t = Date.parse(value);
  check(typeof value === 'string' && Number.isFinite(t) && new Date(t).toISOString() === value,
    'Invalid UTC timestamp');
  return t;
}
function id(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(value),'Invalid ID');
  return value;
}
const HOUR = 3600000;
function manifest(m, name, control) {
  check(m.feed === name && m.tenant === 'demo', 'Unexpected feed or tenant');
  const pin = control[name];
  check(m.snapshot_id === id(pin.snapshot_id) && m.batch_id === id(pin.batch_id) &&
    m.time_origin === control.time_origin && m.captured_at === control.captured_at,
    'Manifest version mismatch');
  date(m.time_origin);
  date(m.captured_at);
  check(Array.isArray(m.expected_ids) && m.expected_count === m.expected_ids.length &&
    m.expected_count <= 10000 && new Set(m.expected_ids.map(id)).size === m.expected_count,
    'Invalid manifest count or ID');
}
async function read(base, m, get, limit) {
  const orders = m.feed === 'orders';
  const key = orders ? 'order_id' : 'customer_id';
  const pending = new Set(m.expected_ids);
  const seen = new Set();
  const rows = new Map();
  let cursor = null;
  for (let i = 0; i < 10000; i++) {
    const url = new URL(orders ? '/commitments' : '/accounts', base);
    if (cursor !== null) url.searchParams.set('cursor',cursor);
    if (limit !== undefined) url.searchParams.set('limit',String(limit));
    const page = await get(url);
    for (const field of ['feed','snapshot_id','batch_id'])
      check(page[field] === m[field], 'Page mismatch '+field);
    check(Array.isArray(page.items) && page.items.length <= (limit ?? 100),'Bad page');
    for (const item of page.items) {
      check(pending.delete(item[key]),'Unexpected or duplicate ID');
      rows.set(item[key],item);
    }
    cursor = page.next_cursor;
    if (cursor === null) {
      check(pending.size === 0,'Incomplete feed');
      return m.expected_ids.map(k => rows.get(k));
    }
    check(typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 2048 &&
      !seen.has(cursor) && page.items.length > 0, 'Invalid or repeated cursor');
    seen.add(cursor);
  }
  throw Error('Page limit exceeded');
}

// Only one normalized representation crosses this boundary. The producer
// owns the pins. A model cannot supply organization, reference or clock.
function normalize(control, orders, accounts) {
  const captured = date(control.captured_at), origin = date(control.time_origin);
  const tickets = new Map();
  for (const a of accounts) {
    check(a.organization_id === 'demo','Wrong organization');
    check(['open','none'].includes(a.ticket_status),'Invalid ticket state');
    check(date(a.updated_at) <= captured, 'Account updated after capture');
    tickets.set(id(a.customer_id),a.ticket_status === 'open');
  }
  const rows = orders.map(c => {
    check(tickets.has(c.customer_id),'Missing account');
    check(date(c.updated_at) <= captured, 'Order updated after capture');
    check(c.currency === 'USD' && Number.isSafeInteger(c.amount_cents) &&
      c.amount_cents >= 0 && c.amount_cents <= 1e10,'Invalid USD amount');
    check(['open','completed','cancelled'].includes(c.status),'Invalid order state');
    const planned = (date(c.planned_completion_at)-origin)/HOUR;
    const due = (date(c.promised_deadline_at)-origin)/HOUR;
    check(Number.isSafeInteger(planned) && Number.isSafeInteger(due),'Fractional schedule hour');
    return {tenant:'demo',id:id(c.order_id),customer:id(c.customer_id),resource:id(c.resource_id),
      planned,due,amount:c.amount_cents,state:c.status,ticket:tickets.get(c.customer_id)};
  });
  check(digest(orders) === control.orders.digest, 'Order content mismatch');
  check(digest(accounts) === control.support.digest, 'Support content mismatch');
  return rows;
}

async function readPair({orders,support,control,clock=Date.now,maxAgeMs=3600000,limit,...budget}) {
  const sources = [orders,support];
  for (const base of sources)
    check(typeof base === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),'Local mock feeds only');
  check(Number.isSafeInteger(maxAgeMs) && maxAgeMs>=0 && maxAgeMs<=HOUR,'Invalid age limit');
  check(limit === undefined || (Number.isInteger(limit) && limit>=1 && limit<=100),'Bad limit');
  const pin = structuredClone(control);
  return withReadBudget(budget,async get => {
    const manifests = () => Promise.all(sources.map(s=>get(s+'/manifest')));
    const initial = await manifests();
    initial.forEach((m,i)=>manifest(m,['orders','support'][i],pin));
    const [items,accounts] = await Promise.all(initial.map((m,i)=>read(sources[i],m,get,limit)));
    const rows = normalize(pin,items,accounts);
    check(isDeepStrictEqual(initial,await manifests()),'Manifest changed during read');
    const asOf = clock();
    const age = asOf-date(pin.captured_at);
    check(Number.isSafeInteger(asOf) && age>=0 && age<=maxAgeMs,'Stale or future capture');
    return {rows,pin,asOf,validUntil:date(pin.captured_at)+maxAgeMs};
  });
}
module.exports = {readPair,digest,normalize};
