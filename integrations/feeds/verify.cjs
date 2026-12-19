'use strict';
// Checks on data that has already been read. No networking here.
// Input is what readFeed returned for each system. Output is rows for the
// decision engine, or a FeedProblem naming the first thing that is wrong.
const crypto = require('node:crypto');
const {FeedProblem, ID_KEYS, validId, isIso} = require('./read.cjs');

const HOUR_MS = 3600000;

// Same recipe the feeds document for manifest.content_sha256, written
// independently: sort records by ID, sort each record's fields by name,
// hash the JSON.
function fingerprint(items, idKey) {
  const byId = [...items].sort((a, b) => (a[idKey] < b[idKey] ? -1 : a[idKey] > b[idKey] ? 1 : 0));
  return crypto.createHash('sha256').update(JSON.stringify(byId.map(item => sortedFields(item)))).digest('hex');
}

// Object.fromEntries keeps every field as an ordinary own field, including
// awkward names such as "__proto__", so nothing is silently dropped.
const sortedFields = item => Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const recordFingerprint = item => crypto.createHash('sha256').update(JSON.stringify(sortedFields(item))).digest('hex');

// Received IDs must equal the IDs the source promised. Count alone is not
// enough: one record swapped for another keeps the count the same.
function checkIds({feed, manifest, items}) {
  const received = new Set(items.map(item => item[ID_KEYS[feed]]));
  for (const id of manifest.expected_ids) {
    if (!received.has(id)) throw new FeedProblem('missing_record', feed + ' incomplete, missing ' + id);
  }
  const promised = new Set(manifest.expected_ids);
  for (const id of received) {
    if (!promised.has(id)) throw new FeedProblem('unexpected_record', feed + ' unexpected ID ' + id);
  }
}

function wholeHours(origin, timestamp, label) {
  if (!isIso(timestamp)) throw new FeedProblem('invalid_record', label + ' is not a timestamp');
  const hours = (Date.parse(timestamp) - Date.parse(origin)) / HOUR_MS;
  if (!Number.isInteger(hours) || Math.abs(hours) > 1e9) throw new FeedProblem('invalid_record', label + ' is not a whole hour from the schedule origin');
  return hours;
}

function checkFresh({feed, manifest}, asOf, maxAgeHours) {
  const ageHours = (asOf.getTime() - Date.parse(manifest.captured_at)) / HOUR_MS;
  if (ageHours < -5 / 60) throw new FeedProblem('clock_mismatch', feed + ' snapshot claims to be captured in the future');
  if (ageHours > maxAgeHours) {
    throw new FeedProblem('stale', feed + ' snapshot is ' + Math.floor(ageHours) + ' hours old, limit is ' + maxAgeHours);
  }
}

// Verify both feeds together and return engine rows in source order.
function checkPair(orders, support, {tenant = 'demo', asOf = new Date(), maxAgeHours = 24, maxSkewMinutes = 60} = {}) {
  if (!(asOf instanceof Date) || Number.isNaN(asOf.getTime())) throw Error('asOf must be a valid date');
  if (!(Number.isFinite(maxAgeHours) && maxAgeHours > 0)) throw Error('maxAgeHours must be a positive number');
  if (!(Number.isFinite(maxSkewMinutes) && maxSkewMinutes >= 0)) throw Error('maxSkewMinutes must be zero or more');
  for (const read of [orders, support]) {
    if (read.manifest.tenant !== tenant) throw new FeedProblem('wrong_tenant', read.feed + ' manifest is for tenant ' + read.manifest.tenant);
    checkIds(read);
  }
  if (orders.manifest.time_origin !== support.manifest.time_origin) {
    throw new FeedProblem('clock_mismatch', 'The two systems disagree about the schedule origin');
  }

  const tickets = new Map();
  for (const account of support.items) {
    if (!validId(account.organization_id)) {
      throw new FeedProblem('invalid_record', 'support account ' + account.customer_id + ' has no valid organization');
    }
    if (account.organization_id !== tenant) {
      throw new FeedProblem('wrong_organization', 'support account ' + account.customer_id + ' belongs to ' + account.organization_id);
    }
    if (account.ticket_status !== 'open' && account.ticket_status !== 'none') {
      throw new FeedProblem('invalid_record', 'support account ' + account.customer_id + ' has an unknown ticket status');
    }
    tickets.set(account.customer_id, account.ticket_status === 'open');
  }

  const origin = orders.manifest.time_origin;
  const rows = orders.items.map(order => {
    const label = 'orders ' + order.order_id;
    if (!validId(order.customer_id) || !validId(order.resource_id)) throw new FeedProblem('invalid_record', label + ' has an invalid customer or resource');
    if (!tickets.has(order.customer_id)) {
      throw new FeedProblem('missing_account', label + ' refers to customer ' + order.customer_id + ', missing account in the support feed');
    }
    if (!Number.isSafeInteger(order.amount_cents) || order.amount_cents < 0 || order.amount_cents > 1e10 || order.currency !== 'USD') {
      throw new FeedProblem('invalid_record', label + ' amount must be whole USD cents');
    }
    if (!['open', 'cancelled', 'completed'].includes(order.status)) throw new FeedProblem('invalid_record', label + ' has an unknown status');
    return {
      tenant,
      id: order.order_id,
      customer: order.customer_id,
      resource: order.resource_id,
      planned: wholeHours(origin, order.planned_completion_at, label + ' planned time'),
      due: wholeHours(origin, order.promised_deadline_at, label + ' deadline'),
      amount: order.amount_cents,
      state: order.status,
      ticket: tickets.get(order.customer_id)
    };
  });

  // Right IDs, right count, but a value was altered. Name the record.
  for (const read of [orders, support]) {
    for (const item of read.items) {
      const id = item[ID_KEYS[read.feed]];
      if (recordFingerprint(item) !== read.manifest.expected_checksums[id]) {
        throw new FeedProblem('content_mismatch', read.feed + ' record ' + id + ' does not match the manifest fingerprint. One of its values differs from the source snapshot.');
      }
    }
    // The per-record fingerprints and the whole-set fingerprint are two
    // statements by the source. They must agree with each other too.
    if (fingerprint(read.items, ID_KEYS[read.feed]) !== read.manifest.content_sha256) {
      throw new FeedProblem('content_mismatch', read.feed + ' manifest contradicts itself: its whole-set fingerprint does not match its records.');
    }
  }
  // Even a source with consistent fingerprints can include an impossible update.
  // Compare to that source's own capture, after diagnosing any content mismatch.
  for (const {feed, manifest, items} of [orders, support]) {
    const capture = Date.parse(manifest.captured_at);
    for (const item of items) {
      if (!isIso(item.updated_at) || Date.parse(item.updated_at) > capture) {
        throw new FeedProblem('invalid_record', 'Invalid source modification time for ' + feed + ' record ' + item[ID_KEYS[feed]]);
      }
    }
  }
  // Control total: the plain sum a finance person would compare.
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  if (total !== orders.manifest.expected_total_cents) {
    throw new FeedProblem('total_mismatch', 'orders add up to ' + total + ' cents, the source states ' + orders.manifest.expected_total_cents);
  }
  for (const read of [orders, support]) checkFresh(read, asOf, maxAgeHours);
  // Each system is fresh on its own. They must also describe roughly the same
  // moment, or a ticket opened in between is invisible to the decision.
  const skewMinutes = Math.abs(Date.parse(orders.manifest.captured_at) - Date.parse(support.manifest.captured_at)) / 60000;
  if (skewMinutes > maxSkewMinutes) {
    throw new FeedProblem('snapshot_skew', 'The two snapshots were captured ' + Math.round(skewMinutes) + ' minutes apart, limit is ' + maxSkewMinutes);
  }

  return {tenant, rows, total, accounts: [...tickets].map(([customer, ticket]) => ({customer, ticket}))};
}

// Data from a source can be malformed in ways no single check anticipates.
// Whatever goes wrong while examining it is reported as a block, never a crash.
function verifyPair(orders, support, options) {
  try {
    return checkPair(orders, support, options);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      throw new FeedProblem('invalid_record', 'A record is malformed and could not be examined');
    }
    throw error;
  }
}

module.exports = {verifyPair, fingerprint, recordFingerprint};
