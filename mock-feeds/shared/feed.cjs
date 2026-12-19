'use strict';
// One feed = one manifest plus a way to read its records page by page.
// No networking here, so this logic can be tested on its own.
const crypto = require('node:crypto');
const {getScenarios} = require('./scenarios.cjs');

const FEEDS = {
  orders: {path: '/commitments', collection: 'commitments', idKey: 'order_id'},
  support: {path: '/accounts', collection: 'accounts', idKey: 'customer_id'}
};
const MAX_PAGE_SIZE = 100;

// An error the HTTP layer can turn into a status code and a JSON body.
class FeedError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// A cursor is a bookmark: "continue from record number N of this snapshot".
// It is encoded and signed so a client cannot invent or edit one, and it names
// the snapshot it belongs to so it cannot be replayed against different data.
// The key is a fixed constant because this is a mock. A real system would use
// a secret that never leaves the server.
const CURSOR_KEY = 'rkv-mock-feed-cursor-v2';
function sign(feed, snapshot, offset) {
  return crypto.createHmac('sha256', CURSOR_KEY).update(feed + '|' + snapshot + '|' + offset).digest('hex').slice(0, 24);
}
function encodeCursor(feed, snapshot, offset) {
  return Buffer.from(JSON.stringify({v: 2, feed, snapshot, offset, sig: sign(feed, snapshot, offset)})).toString('base64url');
}
function decodeCursor(feed, snapshot, text) {
  let cursor;
  try {
    cursor = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    cursor = null;
  }
  const valid = cursor && cursor.v === 2 && cursor.feed === feed && typeof cursor.snapshot === 'string' &&
    Number.isSafeInteger(cursor.offset) && cursor.offset > 0 &&
    encodeCursor(feed, cursor.snapshot, cursor.offset) === text;
  if (!valid) throw new FeedError(400, 'invalid_cursor', 'Cursor was not issued by this feed');
  if (cursor.snapshot !== snapshot) {
    throw new FeedError(409, 'snapshot_mismatch', 'Cursor belongs to snapshot ' + cursor.snapshot + '. Start again from the first page.');
  }
  return cursor.offset;
}

// One fingerprint for the whole dataset. Records are sorted by ID and each
// record's fields are sorted by name, so the result does not depend on page
// size or order of arrival. Any changed value changes the fingerprint.
const sortFields = record => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
function contentDigest(records, idKey) {
  const sorted = [...records].sort((a, b) => (a[idKey] < b[idKey] ? -1 : a[idKey] > b[idKey] ? 1 : 0));
  return sha256(JSON.stringify(sorted.map(sortFields)));
}
// One fingerprint per record, so a consumer can name the record that differs.
const recordDigest = record => sha256(JSON.stringify(sortFields(record)));

function validPageSize(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_PAGE_SIZE;
}

function createFeed({feed, world, scenario = 'none', pageSize = 2, failTimes}) {
  if (!Object.hasOwn(FEEDS, feed)) throw Error('Unknown feed "' + feed + '"');
  if (!validPageSize(pageSize)) throw Error('page-size must be a whole number from 1 to ' + MAX_PAGE_SIZE);
  if (failTimes !== undefined && failTimes !== Infinity && !(Number.isSafeInteger(failTimes) && failTimes >= 0)) {
    throw Error('fail-times must be a whole number or "always"');
  }
  const {path, collection, idKey} = FEEDS[feed];
  const recipes = getScenarios(scenario, feed);
  const original = world[collection];
  const prefix = feed + '-' + world.label;
  const ids = version => ({
    snapshot_id: prefix + '-snap-' + String(version).padStart(4, '0'),
    batch_id: prefix + '-batch-' + String(version).padStart(4, '0')
  });

  // The manifest is built from the untouched records BEFORE any scenario runs.
  // It is the source's independent statement of what a complete read contains.
  const manifest = Object.freeze({
    feed,
    tenant: world.tenant,
    ...ids(1),
    captured_at: world.captured_at,
    time_origin: world.time_origin,
    expected_count: original.length,
    expected_ids: Object.freeze(original.map(record => record[idKey])),
    // Control total: the sum of every order amount. Orders only.
    ...(feed === 'orders' && {expected_total_cents: original.reduce((sum, record) => sum + record.amount_cents, 0)}),
    content_sha256: contentDigest(original, idKey),
    expected_checksums: Object.freeze(Object.fromEntries(original.map(record => [record[idKey], recordDigest(record)])))
  });

  const plan = {
    versions: [{fromPage: 0, ...ids(1), items: structuredClone(original)}],
    dropFinalPage: false,
    repeatCursorAtPage: null,
    fault: null
  };
  for (const recipe of recipes) recipe.apply(plan, {feed, idKey, ids, failTimes, captured_at: world.captured_at});
  // Page slices share the underlying records with subsequent reads. Seal the
  // cloned records after fault injection so callers cannot silently change
  // data covered by the fixed manifest. Both record schemas are flat.
  for (const {items} of plan.versions) {
    for (const record of items) Object.freeze(record);
    Object.freeze(items);
  }
  // This projection is constant size even for a large manifest. A scenario
  // may deliberately serve different data under the clean manifest, so its
  // digest alone must never enable cache reuse.
  const versionInfo = Object.freeze({
    feed: manifest.feed,
    tenant: manifest.tenant,
    snapshot_id: manifest.snapshot_id,
    batch_id: manifest.batch_id,
    captured_at: manifest.captured_at,
    time_origin: manifest.time_origin,
    expected_count: manifest.expected_count,
    ...(feed === 'orders' && {expected_total_cents: manifest.expected_total_cents}),
    content_sha256: manifest.content_sha256,
    fast_path: scenario === 'none'
  });
  // Cursors are tied to the snapshot this server believes it is serving.
  const cursorSnapshot = plan.versions[0].snapshot_id;

  const attempts = new Map(); // page number -> failed attempts so far

  // Returns {body} for a normal page or {fault} when a failure is simulated.
  function page({cursor, limit} = {}) {
    const size = limit ?? pageSize;
    if (!validPageSize(size)) {
      throw new FeedError(400, 'invalid_limit', 'limit must be a whole number from 1 to ' + MAX_PAGE_SIZE);
    }
    const offset = cursor === undefined ? 0 : decodeCursor(feed, cursorSnapshot, cursor);
    const index = Math.floor(offset / size);
    const version = plan.versions.findLast(v => v.fromPage <= index);
    if (offset >= version.items.length && offset > 0) {
      throw new FeedError(400, 'invalid_cursor', 'Cursor points past the end of this feed');
    }

    if (plan.fault && plan.fault.page === index) {
      const failed = attempts.get(index) ?? 0;
      if (failed < plan.fault.times) {
        attempts.set(index, failed + 1);
        return {fault: plan.fault.kind};
      }
    }

    const end = offset + size;
    let next = end < version.items.length ? encodeCursor(feed, cursorSnapshot, end) : null;
    if (plan.dropFinalPage && next !== null && end + size >= version.items.length) next = null;
    if (plan.repeatCursorAtPage === index && offset > 0) next = encodeCursor(feed, cursorSnapshot, offset);

    return {body: {
      feed,
      snapshot_id: version.snapshot_id,
      batch_id: version.batch_id,
      items: version.items.slice(offset, end),
      next_cursor: next
    }};
  }

  return Object.freeze({feed, path, idKey, scenario, manifest, version: versionInfo, page});
}

module.exports = {createFeed, contentDigest, recordDigest, FeedError, FEEDS, MAX_PAGE_SIZE};
