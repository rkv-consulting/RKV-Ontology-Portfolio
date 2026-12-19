'use strict';

const roles = new Map([
  ['commerce', new Map([['ACTION', 'fulfillment'], ['REVIEW', 'account-review']])],
  ['field-service', new Map([['WAITLIST', 'dispatcher'], ['REVIEW', 'dispatcher']])],
  ['property', new Map([['URGENT', 'duty']])],
  ['manufacturing', new Map([['SHORT', 'materials'], ['HOLD', 'materials'], ['REVIEW', 'quality']])]
]);

module.exports = function expectedShift(t, decisionRows) {
  const routing = roles.get(t.domain);
  const changed = t.scenario === 'owner-change';
  const exceptions = [];
  for (const [id, decision, reason, amount] of decisionRows) {
    const role = routing?.get(decision);
    if (!role) continue;
    const site = id.split('R')[0];
    const owner = role + '-' + site + (changed ? '-next' : '');
    const held = decision === 'REVIEW' || reason === 'CHECK_DEADLINE' || reason === 'EARLIER_SHORTAGE';
    const state = held ? 'HELD' : changed ? 'REAPPROVAL' : 'REVIEWED';
    exceptions.push([id, owner, state, amount]);
  }
  return exceptions;
};

if (require.main === module) {
  const assert = require('node:assert/strict');
  const check = (domain, scenario, rows, result) =>
    assert.deepStrictEqual(module.exports({ domain, scenario, seed: 5 }, rows), result);

  check('commerce', 'baseline', [
    ['S12R123', 'ACTION', '', 0, false],
    ['S2R1', 'URGENT', '', 3, true],
    ['S1R20', 'REVIEW', '', 7, true]
  ], [
    ['S12R123', 'fulfillment-S12', 'REVIEWED', 0],
    ['S1R20', 'account-review-S1', 'HELD', 7]
  ]);
  check('field-service', 'owner-change', [
    ['S03R9', 'WAITLIST', '', 1],
    ['S03R10', 'REVIEW', '', 2],
    ['S8R11', 'WAITLIST', 'CHECK_DEADLINE', 4]
  ], [
    ['S03R9', 'dispatcher-S03-next', 'REAPPROVAL', 1],
    ['S03R10', 'dispatcher-S03-next', 'HELD', 2],
    ['S8R11', 'dispatcher-S8-next', 'HELD', 4]
  ]);
  check('property', 'baseline', [
    ['S1R3', 'REVIEW', '', 4],
    ['S12R7', 'URGENT', '', 3]
  ], [['S12R7', 'duty-S12', 'REVIEWED', 3]]);
  check('manufacturing', 'owner-change', [
    ['S8R7', 'SHORT', 'EARLIER_SHORTAGE', 2],
    ['S8R6', 'HOLD', '', 4],
    ['S8R5', 'REVIEW', '', 1]
  ], [
    ['S8R7', 'materials-S8-next', 'HELD', 2],
    ['S8R6', 'materials-S8-next', 'REAPPROVAL', 4],
    ['S8R5', 'quality-S8-next', 'HELD', 1]
  ]);
  check('manufacturing', 'baseline', [], []);
}
