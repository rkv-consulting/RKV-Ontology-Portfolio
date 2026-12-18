'use strict';
// Test helpers. This is a deliberately simple reader, not the production
// consumer. It trusts whatever the feed says so tests can observe failures.
const orders = require('../orders/server.cjs');
const support = require('../support/server.cjs');
const {isoToHour} = require('../shared/dataset.cjs');

const PATHS = {orders: '/commitments', support: '/accounts'};
const modules = {orders, support};

// Start one feed on a free port and stop it when the test ends.
async function start(t, feed, options = {}) {
  const server = modules[feed].create(options);
  const {url} = await server.listen(0);
  t.after(() => server.close());
  return url;
}

async function get(url, {timeoutMs = 2000, method = 'GET'} = {}) {
  const response = await fetch(url, {method, signal: AbortSignal.timeout(timeoutMs)});
  return {status: response.status, headers: response.headers, body: await response.json()};
}

// Follow next_cursor until it is null. Gives up after maxPages.
async function walk(base, feed, {limit, maxPages = 20} = {}) {
  const pages = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    const query = new URLSearchParams();
    if (cursor !== null) query.set('cursor', cursor);
    if (limit !== undefined) query.set('limit', String(limit));
    const {status, body} = await get(base + PATHS[feed] + (query.size ? '?' + query : ''));
    if (status !== 200) throw Error('Unexpected status ' + status + ': ' + JSON.stringify(body));
    pages.push(body);
    cursor = body.next_cursor;
    if (cursor === null) return {pages, items: pages.flatMap(p => p.items), finished: true};
  }
  return {pages, items: pages.flatMap(p => p.items), finished: false};
}

// Map API records to the row shape demo/core.js already understands.
function toEngineRows(manifest, commitments, accounts) {
  const tickets = new Map(accounts.map(a => [a.customer_id, a.ticket_status === 'open']));
  return commitments.map(c => ({
    tenant: manifest.tenant,
    id: c.order_id,
    customer: c.customer_id,
    resource: c.resource_id,
    planned: isoToHour(manifest.time_origin, c.planned_completion_at),
    due: isoToHour(manifest.time_origin, c.promised_deadline_at),
    amount: c.amount_cents,
    state: c.status,
    ticket: tickets.get(c.customer_id)
  }));
}

// Run the existing decision engine on rows and return the headline numbers.
function decide(rows) {
  const model = require('../../demo/core.js');
  const policy = model.defaults('commerce');
  const data = model.analyze(rows, policy.hours);
  const decision = model.plan(data, policy);
  return {
    lateOrders: data.affected,
    customers: data.impacted.map(g => g.customer),
    exposedCents: data.exposure,
    tasks: decision.selected.map(g => g.customer)
  };
}

module.exports = {start, get, walk, toEngineRows, decide, PATHS};
