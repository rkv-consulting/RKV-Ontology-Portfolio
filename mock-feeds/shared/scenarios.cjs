'use strict';
// Failure recipes. A scenario changes what the PAGES serve. It never touches
// the manifest, which always describes the original complete dataset.
//
// Each recipe edits a "plan":
//   plan.versions            what to serve. Usually one entry. Each entry has
//                            {fromPage, snapshot_id, batch_id, items}.
//   plan.dropFinalPage       the page before the last one claims to be the end
//   plan.repeatCursorAtPage  that page hands back its own cursor as "next"
//   plan.fault               {page, kind: 'timeout' | 'unavailable' | 'rate_limited', times}
//
// Records are chosen by position so recipes also work on synthetic data. On
// the incident fixture position 4 in the order feed is K5.

const HOUR_MS = 3600000;
const at = (items, index) => items[Math.min(index, items.length - 1)];
const shift = (timestamp, hours) => new Date(Date.parse(timestamp) + hours * HOUR_MS).toISOString();

function setFault(plan, fault) {
  if (plan.fault) throw Error('Combine at most one of timeout, temporary_failure and rate_limited');
  plan.fault = fault;
}

function flip(record) {
  if ('ticket_status' in record) record.ticket_status = record.ticket_status === 'open' ? 'none' : 'open';
  else record.status = record.status === 'cancelled' ? 'open' : 'cancelled';
}

const scenarios = {
  none: {
    summary: 'Healthy feed. Pages match the manifest exactly.',
    detect: 'Nothing to detect.',
    apply() {}
  },
  missing_record: {
    summary: 'One record is silently left out (order K5, or account C9).',
    detect: 'An ID in manifest.expected_ids never arrives. Received count is one short.',
    apply({versions: [v]}, {feed}) { v.items.splice(feed === 'orders' ? 4 : 2, 1); }
  },
  substituted_record: {
    summary: 'A record is replaced by one with a new ID (K5 becomes K99, or C1 becomes C99). The count still matches.',
    detect: 'Counts agree, so compare IDs: one expected ID is missing and one unexpected ID appears.',
    apply({versions: [v]}, {feed, idKey}) {
      if (feed === 'orders') at(v.items, 4)[idKey] = 'K99';
      else at(v.items, 1)[idKey] = 'C99';
    }
  },
  missing_final_page: {
    summary: 'The second-to-last page reports next_cursor null, so the last page is never offered.',
    detect: 'Pagination ends normally but fewer records arrived than manifest.expected_count.',
    apply(plan) { plan.dropFinalPage = true; }
  },
  duplicate_record: {
    summary: 'A record at a page boundary is served twice (K4 ends page 2 and starts page 3).',
    detect: 'The same ID arrives twice. Received count is one more than expected.',
    apply({versions: [v]}, {feed}) {
      const index = Math.min(feed === 'orders' ? 3 : 1, v.items.length - 1);
      v.items.splice(index + 1, 0, structuredClone(v.items[index]));
    }
  },
  unknown_customer: {
    summary: 'A customer ID that exists nowhere else (K5 points to C404, or account C7 is served as C77).',
    detect: 'Orders: the customer is absent from the support feed. Support: manifest IDs do not match.',
    apply({versions: [v]}, {feed}) {
      if (feed === 'orders') at(v.items, 4).customer_id = 'C404';
      else at(v.items, 3).customer_id = 'C77';
    }
  },
  misassigned_customer: {
    summary: 'An order points to a real but wrong customer (K3 moves from C9 to C7).',
    detect: 'IDs and counts all match. Only manifest.content_sha256 reveals it: the fingerprint of the received records differs.',
    feeds: ['orders'],
    apply({versions: [v]}) {
      const target = at(v.items, 2);
      const other = v.items.find(item => item.customer_id !== target.customer_id);
      if (other) target.customer_id = other.customer_id;
    }
  },
  wrong_organization: {
    summary: 'One account belongs to a different organization (C7 is tagged other-org).',
    detect: 'organization_id on the record differs from manifest.tenant.',
    feeds: ['support'],
    apply({versions: [v]}) { at(v.items, 3).organization_id = 'other-org'; }
  },
  stale: {
    summary: 'Every page comes from an older snapshot (0000). One value is out of date (K8 still open, or the C8 ticket not yet recorded).',
    detect: 'page.snapshot_id differs from manifest.snapshot_id on every page. Record updated_at values are a day old.',
    apply({versions: [v]}, {feed, ids}) {
      Object.assign(v, ids(0));
      for (const item of v.items) item.updated_at = shift(item.updated_at, -24);
      flip(at(v.items, feed === 'orders' ? 7 : 0));
    }
  },
  snapshot_change: {
    summary: 'The source publishes a new snapshot mid-read. Page 1 is snapshot 0001, later pages are 0002 with a changed record (K6 deadline one hour earlier, or a new C9 ticket).',
    detect: 'snapshot_id is not the same on every page. Discard the read and start again.',
    apply({versions}, {feed, ids, captured_at}) {
      const items = structuredClone(versions[0].items);
      const changed = at(items, feed === 'orders' ? 5 : 2);
      if (feed === 'orders') changed.promised_deadline_at = shift(changed.promised_deadline_at, -1);
      else flip(changed);
      changed.updated_at = shift(captured_at, 1);
      versions.push({fromPage: 1, ...ids(2), items});
    }
  },
  repeated_cursor: {
    summary: 'Page 2 returns its own cursor as next_cursor. A naive client loops forever.',
    detect: 'Remember every cursor you have used. Stop when one comes back again.',
    apply(plan) { plan.repeatCursorAtPage = 1; }
  },
  timeout: {
    summary: 'The request for page 2 gets no answer. By default only the first attempt hangs.',
    detect: 'Set a client timeout. Retry the same cursor. Use --fail-times always for a permanent hang.',
    apply(plan, {failTimes}) { setFault(plan, {page: 1, kind: 'timeout', times: failTimes ?? 1}); }
  },
  temporary_failure: {
    summary: 'The request for page 2 returns 503 with Retry-After. By default the first two attempts fail.',
    detect: 'Retry the same cursor a limited number of times. Never treat a 503 as an empty page.',
    apply(plan, {failTimes}) { setFault(plan, {page: 1, kind: 'unavailable', times: failTimes ?? 2}); }
  },
  rate_limited: {
    summary: 'The request for page 2 returns 429 with Retry-After. By default the first two attempts are refused.',
    detect: 'Wait for the Retry-After period, then retry the same cursor a limited number of times.',
    apply(plan, {failTimes}) { setFault(plan, {page: 1, kind: 'rate_limited', times: failTimes ?? 2}); }
  }
};

function getScenario(name, feed) {
  if (!Object.hasOwn(scenarios, name)) {
    throw Error('Unknown scenario "' + name + '". Choose one of: ' + Object.keys(scenarios).join(', '));
  }
  const scenario = scenarios[name];
  if (scenario.feeds && !scenario.feeds.includes(feed)) {
    throw Error('Scenario "' + name + '" only applies to the ' + scenario.feeds.join(', ') + ' feed');
  }
  return scenario;
}

// Several failures can be combined with commas: "missing_record,timeout".
function getScenarios(names, feed) {
  if (typeof names !== 'string' || !names) throw Error('scenario must be a name such as none or missing_record');
  const list = names.split(',');
  if (new Set(list).size !== list.length) throw Error('Scenario listed twice in "' + names + '"');
  return list.map(name => getScenario(name, feed));
}

module.exports = {scenarios, getScenario, getScenarios};
