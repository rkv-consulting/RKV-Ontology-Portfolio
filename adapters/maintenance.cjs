'use strict';

const {validId} = require('../integrations/feeds/read.cjs');

const fields = ['tenant', 'id', 'priority', 'minutesToDue', 'etaMinutes', 'accessConfirmed', 'openCase'];
const validMinutes = value => Number.isSafeInteger(value) && value >= 0;

function forecast({id, priority, openCase, accessConfirmed, etaMinutes, minutesToDue}) {
  if (priority === 'emergency') return {id, decision: 'ESCALATE', reason: 'EMERGENCY'};
  if (openCase) return {id, decision: 'HOLD', reason: 'OPEN_CASE'};
  if (!accessConfirmed) return {id, decision: 'HOLD', reason: 'ACCESS'};
  if (etaMinutes > minutesToDue) return {id, decision: 'REVIEW', reason: 'LATE'};
  return {id, decision: 'CLEAR', reason: 'ON_TIME'};
}

function assess(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Expected an array of maintenance rows');
  const seen = new Set();
  const results = [];
  for (let i = 0; i < rows.length; i++) {
    if (!Object.hasOwn(rows, i)) throw new TypeError('Missing maintenance row at ' + i);
    const row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        Reflect.ownKeys(row).length !== fields.length ||
        !fields.every(key => Object.hasOwn(row, key)) ||
        row.tenant !== 'demo' || !validId(row.id) ||
        (row.priority !== 'emergency' && row.priority !== 'routine') ||
        !validMinutes(row.minutesToDue) || !validMinutes(row.etaMinutes) ||
        typeof row.accessConfirmed !== 'boolean' || typeof row.openCase !== 'boolean') {
      throw new TypeError('Invalid maintenance row at ' + i);
    }
    if (seen.has(row.id)) throw new Error('Duplicate maintenance id at ' + i);
    seen.add(row.id);
    results.push(forecast(row));
  }
  return results;
}

module.exports = {assess};
