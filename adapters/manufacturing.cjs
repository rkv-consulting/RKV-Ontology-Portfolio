'use strict';

const { validId } = require('../integrations/feeds/read.cjs');

const REQUIRED_FIELDS = ['id', 'tenant', 'required', 'available', 'qualityHold', 'openCase'];

function decide(row) {
  if (row.qualityHold) return { decision: 'HOLD', reason: 'QUALITY' };
  if (row.available >= row.required) return { decision: 'CLEAR', reason: 'SUFFICIENT' };
  if (row.openCase) return { decision: 'HOLD', reason: 'OPEN_CASE' };
  return { decision: 'REVIEW', reason: 'SHORTAGE' };
}

function assess(rows) {
  if (!Array.isArray(rows)) {
    throw new TypeError('rows must be an array');
  }

  const seen = new Set();
  const results = [];

  for (let i = 0; i < rows.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(rows, i)) {
      throw new TypeError('rows must not be sparse (missing index ' + i + ')');
    }

    const row = rows[i];

    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new TypeError('row ' + i + ' must be a record');
    }

    for (const field of REQUIRED_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(row, field)) {
        throw new TypeError('row ' + i + ' is missing own field "' + field + '"');
      }
    }

    if (Reflect.ownKeys(row).length !== REQUIRED_FIELDS.length) {
      throw new TypeError('row ' + i + ' contains unexpected fields');
    }

    const { id, tenant, required, available, qualityHold, openCase } = row;

    if (!validId(id)) {
      throw new TypeError('row ' + i + ' has a malformed id');
    }
    if (seen.has(id)) {
      throw new Error('row ' + i + ' has a duplicate id');
    }
    seen.add(id);

    if (tenant !== 'demo') {
      throw new Error('row ' + i + ' tenant must be "demo"');
    }
    if (!Number.isSafeInteger(required) || required <= 0) {
      throw new TypeError('row ' + i + ' required must be a safe integer greater than 0');
    }
    if (!Number.isSafeInteger(available) || available < 0) {
      throw new TypeError('row ' + i + ' available must be a safe integer greater than or equal to 0');
    }
    if (typeof qualityHold !== 'boolean') {
      throw new TypeError('row ' + i + ' qualityHold must be a boolean');
    }
    if (typeof openCase !== 'boolean') {
      throw new TypeError('row ' + i + ' openCase must be a boolean');
    }

    const outcome = decide({ required, available, qualityHold, openCase });
    results.push({ id: id, decision: outcome.decision, reason: outcome.reason });
  }

  return results;
}

module.exports = { assess };
