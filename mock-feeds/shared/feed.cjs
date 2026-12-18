'use strict';
// One feed = one manifest plus a way to read its records page by page.
// No networking here, so this logic can be tested on its own.
const {getScenario} = require('./scenarios.cjs');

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

// A cursor is a bookmark: "continue from record number N of this feed".
// It is encoded so clients treat it as opaque text and never do maths on it.
function encodeCursor(feed, offset) {
  return Buffer.from(JSON.stringify({v: 1, feed, offset})).toString('base64url');
}
function decodeCursor(feed, text) {
  let cursor;
  try {
    cursor = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    cursor = null;
  }
  const valid = cursor && cursor.v === 1 && cursor.feed === feed &&
    Number.isSafeInteger(cursor.offset) && cursor.offset > 0 &&
    encodeCursor(feed, cursor.offset) === text;
  if (!valid) throw new FeedError(400, 'invalid_cursor', 'Cursor was not issued by this feed');
  return cursor.offset;
}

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
  const recipe = getScenario(scenario, feed);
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
    expected_ids: Object.freeze(original.map(record => record[idKey]))
  });

  const plan = {
    versions: [{fromPage: 0, ...ids(1), items: structuredClone(original)}],
    dropFinalPage: false,
    repeatCursorAtPage: null,
    fault: null
  };
  recipe.apply(plan, {feed, idKey, ids, failTimes, captured_at: world.captured_at});

  const attempts = new Map(); // page number -> failed attempts so far

  // Returns {body} for a normal page or {fault} when a failure is simulated.
  function page({cursor, limit} = {}) {
    const size = limit ?? pageSize;
    if (!validPageSize(size)) {
      throw new FeedError(400, 'invalid_limit', 'limit must be a whole number from 1 to ' + MAX_PAGE_SIZE);
    }
    const offset = cursor === undefined ? 0 : decodeCursor(feed, cursor);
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
    let next = end < version.items.length ? encodeCursor(feed, end) : null;
    if (plan.dropFinalPage && next !== null && end + size >= version.items.length) next = null;
    if (plan.repeatCursorAtPage === index && offset > 0) next = encodeCursor(feed, offset);

    return {body: {
      feed,
      snapshot_id: version.snapshot_id,
      batch_id: version.batch_id,
      items: version.items.slice(offset, end),
      next_cursor: next
    }};
  }

  return {feed, path, idKey, scenario, manifest, page};
}

module.exports = {createFeed, FeedError, FEEDS, MAX_PAGE_SIZE};
