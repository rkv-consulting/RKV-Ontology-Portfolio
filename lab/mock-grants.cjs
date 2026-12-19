'use strict';
// Offline, in-memory, synthetic grant lifecycle for the mock feeds only.
// No credentials, environment, network or persistence: markers are inert
// demo strings and every time value comes from an injected clock.

// Independent synthetic identifiers prevent collisions after process restart.
// Audit identifiers are unrelated to the markers used by the mock reader.
const {randomUUID} = require('node:crypto');
const FEEDS = Object.freeze(['orders', 'support']);
const TENANTS = Object.freeze(['demo', 'demo-b']);
const MARKER = /^INERT-DEMO-[A-Za-z0-9-]{1,40}$/;
const CODES = Object.freeze(['invalid_request', 'unknown_marker', 'tenant_mismatch', 'feed_mismatch',
  'expired', 'revoked', 'superseded', 'active_exists', 'marker_reuse', 'clock_rollback', 'clock_invalid']);

class GrantDenied extends Error {
  constructor(code) { super('Grant denied: ' + code); this.code = code; }
}

function defaultMarkers() {
  let n = 0;
  return () => 'INERT-DEMO-' + String(++n).padStart(6, '0');
}

// Intervals are integer milliseconds: valid when issuedAt <= now < expiresAt.
function createGrantBook({clock, ttlMs, markers = defaultMarkers(), tenants = TENANTS, feeds = FEEDS} = {}) {
  if (typeof clock !== 'function' || typeof markers !== 'function' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 ||
      !tenants.every(t => TENANTS.includes(t)) || !feeds.every(f => FEEDS.includes(f)))
    throw Error('Invalid grant book configuration');
  const allowTenants = new Set(tenants), allowFeeds = new Set(feeds);
  const byMarker = new Map(), byId = new Map(), active = new Map(), issued = new Set(), log = [];
  const markerNamespace = randomUUID();
  let last = null, halted = null;

  // Only allowlisted tenant/feed values reach the audit; anything else is recorded as null.
  const safeTenant = t => (allowTenants.has(t) ? t : null);
  const safeFeed = f => (allowFeeds.has(f) ? f : null);
  function audit(at, action, outcome, code, tenant, feed, grant) {
    log.push(Object.freeze({seq: log.length + 1, at, action, outcome, code: code || null,
      tenant: safeTenant(tenant), feed: safeFeed(feed), grant: grant || null}));
  }
  function deny(at, action, code, tenant, feed, grant) {
    audit(at, action, 'denied', code, tenant, feed, grant);
    throw new GrantDenied(code);
  }
  // Every operation reads the clock first; a non-integer or backwards clock halts the book for good.
  function now(action) {
    if (halted) deny(last, action, halted);
    let at;
    try { at = clock(); } catch { halted = 'clock_invalid'; deny(last, action, halted); }
    if (!Number.isSafeInteger(at)) { halted = 'clock_invalid'; deny(last, action, halted); }
    if (last !== null && at < last) { halted = 'clock_rollback'; deny(last, action, halted); }
    last = at;
    return at;
  }
  const scoped = (t, f) => allowTenants.has(t) && allowFeeds.has(f);
  const key = (t, f) => t + '\u0000' + f;

  function mint(at, action, tenant, feed, previous) {
    if (!Number.isSafeInteger(at + ttlMs)) { halted = 'clock_invalid'; deny(at, action, halted, tenant, feed); }
    let marker;
    try { marker = markers(); } catch { halted = 'invalid_request'; deny(at, action, halted, tenant, feed); }
    if (typeof marker !== 'string' || !MARKER.test(marker)) { halted = 'invalid_request'; deny(at, action, 'invalid_request', tenant, feed); }
    if (issued.has(marker)) { halted = 'marker_reuse'; deny(at, action, 'marker_reuse', tenant, feed); }
    const id = 'g' + randomUUID();
    if (previous) {
      previous.status = 'superseded';
      audit(at, 'rotate', 'superseded', null, tenant, feed, previous.id);
    }
    issued.add(marker);
    marker = marker + '-' + markerNamespace;
    const grant = {id, tenant, feed, marker, issuedAt: at, expiresAt: at + ttlMs, status: 'active'};
    byMarker.set(marker, grant); byId.set(grant.id, grant); active.set(key(tenant, feed), grant);
    audit(at, action, 'granted', null, tenant, feed, grant.id);
    return Object.freeze({grant: grant.id, marker, tenant, feed, issuedAt: grant.issuedAt, expiresAt: grant.expiresAt});
  }

  // Resolves a presented marker against the requested scope or throws a fixed code.
  function verify(at, action, request) {
    const {tenant, feed, marker} = request ?? {};
    if (!scoped(tenant, feed) || typeof marker !== 'string') deny(at, action, 'invalid_request', tenant, feed);
    const grant = byMarker.get(marker);
    if (!grant) deny(at, action, 'unknown_marker', tenant, feed);
    if (grant.tenant !== tenant) deny(at, action, 'tenant_mismatch', tenant, feed, grant.id);
    if (grant.feed !== feed) deny(at, action, 'feed_mismatch', tenant, feed, grant.id);
    if (grant.status !== 'active') deny(at, action, grant.status, tenant, feed, grant.id);
    if (at >= grant.expiresAt) deny(at, action, 'expired', tenant, feed, grant.id);
    return grant;
  }

  return Object.freeze({
    issue(request) {
      const {tenant, feed} = request ?? {};
      const at = now('issue');
      if (!scoped(tenant, feed)) deny(at, 'issue', 'invalid_request', tenant, feed);
      const current = active.get(key(tenant, feed));
      if (current && current.status === 'active' && at < current.expiresAt) deny(at, 'issue', 'active_exists', tenant, feed, current.id);
      return mint(at, 'issue', tenant, feed);
    },
    check(request) {
      const at = now('check');
      const grant = verify(at, 'check', request);
      audit(at, 'check', 'allowed', null, grant.tenant, grant.feed, grant.id);
      return Object.freeze({grant: grant.id, tenant: grant.tenant, feed: grant.feed, expiresAt: grant.expiresAt});
    },
    rotate(request) {
      const at = now('rotate');
      const previous = verify(at, 'rotate', request);
      return mint(at, 'rotate', previous.tenant, previous.feed, previous);
    },
    revoke(request) {
      const {tenant, feed, grant} = request ?? {};
      const at = now('revoke');
      const record = byId.get(grant);
      if (!scoped(tenant, feed) || !record) deny(at, 'revoke', 'invalid_request', tenant, feed);
      if (record.tenant !== tenant) deny(at, 'revoke', 'tenant_mismatch', tenant, feed, record.id);
      if (record.feed !== feed) deny(at, 'revoke', 'feed_mismatch', tenant, feed, record.id);
      if (record.status !== 'active') deny(at, 'revoke', record.status, tenant, feed, record.id);
      record.status = 'revoked';
      audit(at, 'revoke', 'revoked', null, tenant, feed, record.id);
      return Object.freeze({grant: record.id, status: 'revoked'});
    },
    // A fresh deep-frozen copy; entries hold only fixed codes, allowlisted scope and grant ids.
    exportAudit() { return Object.freeze(log.slice()); },
    halted() { return halted; },
  });
}

module.exports = {createGrantBook, GrantDenied, CODES, FEEDS, TENANTS};
