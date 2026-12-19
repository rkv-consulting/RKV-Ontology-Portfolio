'use strict';
// The fictional "world" both mock systems describe. The order system exposes
// its commitments, the support system exposes its accounts. Both are built
// from the same world so customer IDs line up across the two feeds.
//
// Everything here is synthetic. No real customer data.

const HOUR_MS = 3600000;
const TENANT = 'demo';
// Hour zero of the schedule. The CSV example uses whole hours ("planned 10").
// A real API returns timestamps, so hour 10 becomes 2026-12-17T10:00:00.000Z.
const TIME_ORIGIN = '2026-12-17T00:00:00.000Z';
// When the source system took this snapshot. Fixed so every run is identical.
const CAPTURED_AT = '2026-12-18T12:00:00.000Z';

// Same nine commitments as examples/incident/commitments.csv.
// [order, customer, resource, planned hour, due hour, USD cents, status]
const INCIDENT_COMMITMENTS = [
  ['K1', 'C7', 'R1', 10, 10, 12011, 'open'],
  ['K2', 'C8', 'R1', 10, 33, 100000, 'open'],
  ['K3', 'C9', 'R1', 10, 11, 46325, 'open'],
  ['K4', 'C1', 'R1', 10, 32, 30000, 'open'],
  ['K5', 'C7', 'R1', 10, 13, 20989, 'open'],
  ['K6', 'C7', 'R1', 10, 34, 99001, 'open'],
  ['K7', 'C9', 'R1', 10, 9, 99002, 'open'],
  ['K8', 'C9', 'R1', 10, 11, 99003, 'cancelled'],
  ['K9', 'C7', 'R2', 10, 11, 99004, 'open']
];
// Same four accounts as examples/incident/accounts.csv. [customer, has open ticket]
const INCIDENT_ACCOUNTS = [['C8', true], ['C1', false], ['C9', false], ['C7', false]];

const hourToIso = (origin, hour) => new Date(Date.parse(origin) + hour * HOUR_MS).toISOString();
const isoToHour = (origin, timestamp) => (Date.parse(timestamp) - Date.parse(origin)) / HOUR_MS;

function isIsoTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

// Turn compact tuples into the records each API returns.
function buildWorld(label, commitments, accounts, capturedAt = CAPTURED_AT) {
  // "now" trades reproducibility for a snapshot that looks fresh to a real clock.
  if (capturedAt === 'now') capturedAt = new Date().toISOString();
  if (!isIsoTimestamp(capturedAt)) throw Error('captured-at must look like 2026-12-18T12:00:00.000Z');
  // Each record was "last changed" a little before the snapshot was taken.
  const changedAt = index => new Date(Date.parse(capturedAt) - (index + 1) * 15 * 60000).toISOString();
  return {
    label,
    tenant: TENANT,
    time_origin: TIME_ORIGIN,
    captured_at: capturedAt,
    commitments: commitments.map(([id, customer, resource, planned, due, cents, status], i) => ({
      order_id: id,
      customer_id: customer,
      resource_id: resource,
      planned_completion_at: hourToIso(TIME_ORIGIN, planned),
      promised_deadline_at: hourToIso(TIME_ORIGIN, due),
      amount_cents: cents,
      currency: 'USD',
      status,
      updated_at: changedAt(i)
    })),
    accounts: accounts.map(([customer, ticket], i) => ({
      customer_id: customer,
      organization_id: TENANT,
      ticket_status: ticket ? 'open' : 'none',
      updated_at: changedAt(i)
    }))
  };
}

// Reproducible larger world. The same seed and count always give the same
// records, in the same order, on any machine.
function syntheticTuples(seed, count) {
  const whole = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;
  if (!whole(seed, 1, 2147483646)) throw Error('seed must be a whole number from 1 to 2147483646');
  if (!whole(count, 10, 10000)) throw Error('count must be a whole number from 10 to 10000');
  let state = seed;
  // Park-Miller generator: tiny, well known, and identical everywhere.
  const next = limit => {
    state = (state * 16807) % 2147483647;
    return Math.floor(state * limit / 2147483647);
  };
  const accountCount = Math.max(5, Math.ceil(count / 3));
  const pad = (prefix, n, width) => prefix + String(n).padStart(width, '0');
  const statuses = ['completed', 'cancelled', 'open', 'open', 'open', 'open', 'open', 'open', 'open', 'open'];
  const commitments = [];
  for (let i = 1; i <= count; i++) {
    const customer = pad('C', 1 + next(accountCount), 6);
    const resource = 'R' + (1 + next(5));
    const planned = 1 + next(168);
    const due = planned + next(67) - 6;
    const cents = (40 + next(1211)) * 100;
    commitments.push([pad('K', i, 7), customer, resource, planned, due, cents, statuses[next(10)]]);
  }
  const accounts = [];
  for (let c = 1; c <= accountCount; c++) accounts.push([pad('C', c, 6), c % 11 === 0]);
  return {commitments, accounts};
}

function loadWorld({dataset = 'incident', seed = 42, count = 30, capturedAt} = {}) {
  if (dataset === 'incident-reassigned') {
    // Move K3 before manifest generation. Both customers already have support records.
    const moved = INCIDENT_COMMITMENTS.map(([id, customer, ...rest]) =>
      [id, id === 'K3' ? 'C7' : customer, ...rest]);
    return buildWorld('incident', moved, INCIDENT_ACCOUNTS, capturedAt);
  }
  if (dataset === 'incident') {
    return buildWorld('incident', INCIDENT_COMMITMENTS, INCIDENT_ACCOUNTS, capturedAt);
  }
  if (dataset === 'synthetic') {
    const {commitments, accounts} = syntheticTuples(seed, count);
    return buildWorld('synthetic-s' + seed + '-n' + count, commitments, accounts, capturedAt);
  }
  throw Error('Unknown dataset "' + dataset + '". Use incident, incident-reassigned or synthetic.');
}

module.exports = {loadWorld, hourToIso, isoToHour, isIsoTimestamp, HOUR_MS, TENANT, TIME_ORIGIN, CAPTURED_AT};
