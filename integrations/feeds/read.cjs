'use strict';
// Careful reader for one paginated feed. It assumes the feed may be slow,
// broken, hostile or wrong, and stops with a named problem instead of guessing.

// Every way a read can fail has a short code so callers and tests can tell
// the cases apart without parsing sentences.
class FeedProblem extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FeedProblem';
    this.code = code;
  }
}

const PATHS = {orders: '/commitments', support: '/accounts'};
const ID_KEYS = {orders: 'order_id', support: 'customer_id'};
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const RETRYABLE = new Set([429, 502, 503, 504]); // usually temporary
const DEFAULTS = {
  timeoutMs: 5000,       // one request
  deadlineMs: 120000,    // the whole read of one feed, retries included
  retries: 3,
  backoffMs: 200,
  maxWaitMs: 5000,
  maxBytes: 5 * 1024 * 1024, // one response body
  maxRecords: 100000,    // largest dataset this in-memory reader accepts
  maxPageRecords: 1000
};
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(value);
const isIso = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// This phase only talks to mock systems on this computer.
function localBase(feed, input) {
  let url;
  try { url = new URL(input); } catch { throw new FeedProblem('invalid_url', feed + ' URL is not valid'); }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.host.replace(/:\d+$/, ''))) {
    throw new FeedProblem('invalid_url', feed + ' URL must be a local mock feed such as http://127.0.0.1:4101');
  }
  return url.origin;
}

// Read a JSON body without trusting its size.
async function readJson(feed, response, maxBytes) {
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) throw new FeedProblem('response_too_large', '');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) throw new FeedProblem('response_too_large', '');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    if (error instanceof FeedProblem) throw new FeedProblem(error.code, feed + ' feed sent more than ' + maxBytes + ' bytes in one response');
    throw new FeedProblem('invalid_response', feed + ' feed did not return complete JSON');
  }
}

// One GET. Timeouts, dropped connections and the statuses in RETRYABLE are
// retried on the SAME url a limited number of times. Everything else is final.
async function request(feed, url, s) {
  let last;
  for (let attempt = 0; attempt <= s.retries; attempt++) {
    if (attempt > 0) await s.sleep(Math.min(s.maxWaitMs, Math.max(s.backoffMs * 2 ** (attempt - 1), last.retryAfterMs ?? 0)));
    const remaining = s.deadlineAt - Date.now();
    if (remaining <= 0) throw new FeedProblem('deadline_exceeded', feed + ' feed did not finish within ' + s.deadlineMs + ' ms');
    // Opt-in gate run before every attempt, retries included. Absent for existing callers.
    if (s.beforeRequest) s.beforeRequest();
    let response;
    try {
      response = await fetch(url, {
        headers: s.token ? {authorization: 'Bearer ' + s.token} : {},
        redirect: 'manual', // never follow a feed to another address
        signal: AbortSignal.timeout(Math.min(s.timeoutMs, remaining))
      });
    } catch (error) {
      last = {reason: error.name === 'TimeoutError' ? 'timeout' : 'unreachable'};
      continue;
    }
    if (RETRYABLE.has(response.status)) {
      const seconds = Number(response.headers.get('retry-after'));
      last = {reason: response.status === 429 ? 'rate_limited' : 'unavailable',
        retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0};
      await response.body?.cancel().catch(() => {});
      continue;
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new FeedProblem('redirect_refused', feed + ' feed tried to redirect the request. Redirects are not followed.');
    }
    const body = await readJson(feed, response, s.maxBytes);
    if (response.status === 200) return body;
    if (response.status === 401) throw new FeedProblem('unauthorized', feed + ' feed rejected the access token');
    if (response.status === 409) throw new FeedProblem('snapshot_mismatch', feed + ' snapshot changed during the read. Start again.');
    const code = body?.error?.code;
    throw new FeedProblem('http_error', feed + ' feed answered ' + response.status + (validId(code) ? ' ' + code : ''));
  }
  throw new FeedProblem(last.reason, feed + ' feed ' + last.reason + ' after ' + (s.retries + 1) + ' attempts');
}

function checkManifest(feed, m, maxRecords) {
  const ok = m && typeof m === 'object' && !Array.isArray(m) && m.feed === feed && validId(m.tenant) &&
    text(m.snapshot_id) && text(m.batch_id) && isIso(m.captured_at) && isIso(m.time_origin) &&
    Array.isArray(m.expected_ids) && m.expected_ids.length > 0 && m.expected_ids.length <= maxRecords &&
    m.expected_ids.every(validId) &&
    new Set(m.expected_ids).size === m.expected_ids.length && m.expected_count === m.expected_ids.length &&
    typeof m.content_sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.content_sha256) &&
    m.expected_checksums && typeof m.expected_checksums === 'object' && !Array.isArray(m.expected_checksums) &&
    Object.keys(m.expected_checksums).length === m.expected_ids.length &&
    m.expected_ids.every(id => Object.hasOwn(m.expected_checksums, id) && typeof m.expected_checksums[id] === 'string' &&
      /^[0-9a-f]{64}$/.test(m.expected_checksums[id])) &&
    // The order system also states the sum of all amounts, a plain control total.
    (feed !== 'orders' || (Number.isSafeInteger(m.expected_total_cents) && m.expected_total_cents >= 0));
  if (!ok) throw new FeedProblem('invalid_manifest', feed + ' manifest is missing fields or contradicts itself');
  return m;
}

// Read the manifest, then every page. Returns {manifest, items} only if the
// pages are structurally sound and all belong to the manifest's snapshot.
async function readFeed(feed, baseUrl, options = {}) {
  if (!Object.hasOwn(PATHS, feed)) throw Error('Unknown feed ' + feed);
  const s = {...DEFAULTS, sleep: wait, ...options};
  const {pageSize} = s; // records per request. Left out, the feed decides.
  if (pageSize !== undefined && !(Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 100)) {
    throw Error('pageSize must be a whole number from 1 to 100');
  }
  for (const name of ['timeoutMs', 'deadlineMs', 'maxBytes', 'maxRecords', 'maxPageRecords']) {
    if (!(Number.isFinite(s[name]) && s[name] > 0)) throw Error(name + ' must be a positive number');
  }
  if (!(Number.isSafeInteger(s.retries) && s.retries >= 0 && s.retries <= 10)) throw Error('retries must be a whole number from 0 to 10');
  if (s.beforeRequest !== undefined && typeof s.beforeRequest !== 'function') throw Error('beforeRequest must be a function');
  if (s.beforeRequest && s.getJson) throw Error('beforeRequest cannot be combined with getJson');
  s.deadlineAt = Date.now() + s.deadlineMs;
  const base = localBase(feed, baseUrl);
  const idKey = ID_KEYS[feed];
  // The batch reader shares a bounded transport and cancellation across both feeds.
  const get = s.getJson ?? (url => request(feed, url, s));
  const manifest = checkManifest(feed, await get(base + '/manifest'), s.maxRecords);

  const items = [], seenIds = new Set(), usedCursors = new Set();
  let cursor = null;
  for (;;) {
    const query = new URLSearchParams();
    if (cursor !== null) query.set('cursor', cursor);
    if (pageSize !== undefined) query.set('limit', String(pageSize));
    const page = await get(base + PATHS[feed] + (query.size ? '?' + query : ''));
    const shaped = page && typeof page === 'object' && page.feed === feed && text(page.snapshot_id) && text(page.batch_id) &&
      Array.isArray(page.items) && page.items.length > 0 && page.items.length <= s.maxPageRecords &&
      (page.next_cursor === null || (typeof page.next_cursor === 'string' && page.next_cursor.length > 0 && page.next_cursor.length <= 2000));
    if (!shaped) throw new FeedProblem('invalid_page', feed + ' page is malformed, empty or oversized');
    if (page.snapshot_id !== manifest.snapshot_id || page.batch_id !== manifest.batch_id) {
      throw new FeedProblem('snapshot_mismatch', feed + ' page is from snapshot ' + page.snapshot_id +
        ' but the manifest describes ' + manifest.snapshot_id);
    }
    for (const item of page.items) {
      const id = item && typeof item === 'object' && !Array.isArray(item) ? item[idKey] : undefined;
      if (!validId(id)) throw new FeedProblem('invalid_record', feed + ' record has no valid ' + idKey);
      if (seenIds.has(id)) throw new FeedProblem('duplicate_record', feed + ' sent ' + id + ' more than once');
      seenIds.add(id);
      items.push(item);
    }
    if (page.next_cursor === null) return {feed, manifest, items};
    if (page.next_cursor === cursor || usedCursors.has(page.next_cursor)) {
      throw new FeedProblem('repeated_cursor', feed + ' feed returned a cursor that was already used');
    }
    // A healthy feed never sends more than it promised. This also bounds the loop.
    if (items.length >= manifest.expected_count) {
      throw new FeedProblem('too_many_records', feed + ' feed offers more pages after all ' + manifest.expected_count + ' expected records arrived');
    }
    usedCursors.add(page.next_cursor);
    cursor = page.next_cursor;
  }
}

module.exports = {readFeed, FeedProblem, ID_KEYS, DEFAULTS, validId, isIso};
