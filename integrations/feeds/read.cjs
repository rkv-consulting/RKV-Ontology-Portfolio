'use strict';
// Careful reader for one paginated feed. It assumes the feed may be slow,
// broken or wrong, and stops with a named problem instead of guessing.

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
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(value);
const isIso = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// This phase only talks to mock systems on this computer.
function localBase(feed, text) {
  let url;
  try { url = new URL(text); } catch { throw new FeedProblem('invalid_url', feed + ' URL is not valid: ' + text); }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.host.replace(/:\d+$/, ''))) {
    throw new FeedProblem('invalid_url', feed + ' URL must be a local mock feed such as http://127.0.0.1:4101');
  }
  return url.origin;
}

// One GET with a timeout. Timeouts, dropped connections, 429 and the gateway
// errors 502, 503 and 504 are usually temporary, so they are
// retried on the SAME url a limited number of times. Everything else is final.
async function request(feed, url, {token, timeoutMs, retries, backoffMs, maxWaitMs, sleep}) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(Math.min(maxWaitMs, Math.max(backoffMs * 2 ** (attempt - 1), last.retryAfterMs ?? 0)));
    let response;
    try {
      response = await fetch(url, {
        headers: token ? {authorization: 'Bearer ' + token} : {},
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      last = {reason: error.name === 'TimeoutError' ? 'timeout' : 'unreachable'};
      continue;
    }
    if ([429, 502, 503, 504].includes(response.status)) {
      const seconds = Number(response.headers.get('retry-after'));
      last = {reason: response.status === 429 ? 'rate_limited' : 'unavailable',
        retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 0};
      await response.body?.cancel();
      continue;
    }
    let body;
    try { body = await response.json(); } catch { throw new FeedProblem('invalid_response', feed + ' feed did not return JSON'); }
    if (response.status === 200) return body;
    if (response.status === 401) throw new FeedProblem('unauthorized', feed + ' feed rejected the access token');
    if (response.status === 409) throw new FeedProblem('snapshot_mismatch', feed + ' snapshot changed during the read. Start again.');
    throw new FeedProblem('http_error', feed + ' feed answered ' + response.status + ' ' + (body?.error?.code ?? ''));
  }
  throw new FeedProblem(last.reason, feed + ' feed ' + last.reason + ' after ' + (retries + 1) + ' attempts');
}

function checkManifest(feed, m) {
  const ok = m && typeof m === 'object' && m.feed === feed && validId(m.tenant) &&
    typeof m.snapshot_id === 'string' && m.snapshot_id && typeof m.batch_id === 'string' && m.batch_id &&
    isIso(m.captured_at) && isIso(m.time_origin) &&
    Array.isArray(m.expected_ids) && m.expected_ids.length > 0 && m.expected_ids.every(validId) &&
    new Set(m.expected_ids).size === m.expected_ids.length && m.expected_count === m.expected_ids.length &&
    typeof m.content_sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.content_sha256) &&
    m.expected_checksums && typeof m.expected_checksums === 'object' &&
    Object.keys(m.expected_checksums).length === m.expected_ids.length &&
    m.expected_ids.every(id => /^[0-9a-f]{64}$/.test(m.expected_checksums[id]));
  if (!ok) throw new FeedProblem('invalid_manifest', feed + ' manifest is missing fields or contradicts itself');
  return m;
}

// Read the manifest, then every page. Returns {manifest, items} only if the
// pages are structurally sound and all belong to the manifest's snapshot.
async function readFeed(feed, baseUrl, options = {}) {
  if (!Object.hasOwn(PATHS, feed)) throw Error('Unknown feed ' + feed);
  const settings = {timeoutMs: 5000, retries: 3, backoffMs: 200, maxWaitMs: 5000, sleep: wait, ...options};
  const {pageSize} = settings; // records per request. Left out, the feed decides.
  if (pageSize !== undefined && !(Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 100)) {
    throw Error('pageSize must be a whole number from 1 to 100');
  }
  const base = localBase(feed, baseUrl);
  const idKey = ID_KEYS[feed];
  const manifest = checkManifest(feed, await request(feed, base + '/manifest', settings));

  const items = [], seenIds = new Set(), usedCursors = new Set();
  let cursor = null;
  for (;;) {
    const query = new URLSearchParams();
    if (cursor !== null) query.set('cursor', cursor);
    if (pageSize !== undefined) query.set('limit', String(pageSize));
    const url = base + PATHS[feed] + (query.size ? '?' + query : '');
    const page = await request(feed, url, settings);
    const shaped = page && page.feed === feed && Array.isArray(page.items) && page.items.length > 0 &&
      (page.next_cursor === null || (typeof page.next_cursor === 'string' && page.next_cursor));
    if (!shaped) throw new FeedProblem('invalid_page', feed + ' page is malformed or empty');
    if (page.snapshot_id !== manifest.snapshot_id || page.batch_id !== manifest.batch_id) {
      throw new FeedProblem('snapshot_mismatch', feed + ' page is from snapshot ' + page.snapshot_id +
        ' but the manifest describes ' + manifest.snapshot_id);
    }
    for (const item of page.items) {
      const id = item?.[idKey];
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

module.exports = {readFeed, FeedProblem, ID_KEYS, validId, isIso};
