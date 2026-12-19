'use strict';
// Scoped literal search over shift evidence (lab, offline, synthetic).
// Every call re-derives evidence for the supplied principal, so role changes and
// revocation take effect immediately and nothing is cached between calls.
const shift = require('./shift.cjs');

const MAX_QUERY = 200;

function normalizeQuery(query) {
  if (typeof query !== 'string') throw new TypeError('Invalid query');
  const trimmed = query.trim();
  if (!trimmed || query.length > MAX_QUERY || /[\u0000-\u001f\u007f]/.test(query)) {
    throw new RangeError('Invalid query');
  }
  return trimmed.toLowerCase();
}

// Only string field values are compared, as literal case-insensitive substrings.
const matches = (item, needle) =>
  Object.values(item).some(value => typeof value === 'string' && value.toLowerCase().includes(needle));

function search(input, principal, query) {
  const needle = normalizeQuery(query);
  const data = shift.evidence(input, principal);
  const results = [];
  for (const {name, items} of data.groups) {
    for (const item of items) if (matches(item, needle)) results.push({name, item: {...item}});
  }
  return {total: results.length, results};
}

module.exports = {search, MAX_QUERY};
