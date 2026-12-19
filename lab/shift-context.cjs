'use strict';

/*
 * Shift context (lab, offline, synthetic, no model calls).
 *
 * context(input, principal) -> { groups: [{ name, items: [{ decision?, reason? }] }] }
 *
 * Builds the smallest structured view of a shift that could later be placed
 * in a prompt. It calls shift.evidence on every invocation (no cache), so a
 * revoked principal or a changed role takes effect on the next call and access
 * errors propagate unchanged.
 *
 * Only fixed codes from the allowlists below leave this module. Source text,
 * identifiers, units, categories, quantities, scope, tenant, role, counts,
 * handoff instructions and any other field are never copied. A decision or
 * reason that is absent is omitted. A present code outside the allowlist turns
 * the whole item into REVIEW / UNRECOGNIZED_CODE so unknown work stays visible
 * without repeating its text. The unscoped-intake alert is kept for supervisors
 * only, always as URGENT / UNSCOPED_INTAKE, and dropped for every other role.
 */

const shift = require('./shift.cjs');

const codes = (...values) => Object.freeze(values);

// Per-group allowlists mirror the fixed codes produced by work-queues.cjs.
const ALLOWED = Object.freeze({
  commerce: Object.freeze({
    decision: codes('REVIEW', 'CLEAR', 'ACTION'),
    reason: codes('MALFORMED_LINE', 'DUPLICATE_LINE', 'OVER_COVERED', 'REVERSAL_EXCEEDS_COVERAGE',
      'COVERED', 'REVERSED_UNCOVERED', 'UNCOVERED', 'MALFORMED_ORDER', 'DUPLICATE_ORDER',
      'LINE_SCOPE_MISMATCH')
  }),
  fieldService: Object.freeze({
    decision: codes('REVIEW', 'CLOSED', 'WAITLIST', 'BOOKED'),
    reason: codes('MALFORMED_REQUEST', 'DUPLICATE_REQUEST', 'DECLINED', 'INELIGIBLE', 'AMBIGUOUS_SLOT',
      'UNKNOWN_SLOT', 'MIXED_SLOT_MODES', 'SLOT_FULL', 'MISSING_TRAVEL_TIME', 'TRAVEL_CONFLICT',
      'CAPACITY_AVAILABLE')
  }),
  property: Object.freeze({
    decision: codes('URGENT', 'ROUTINE'),
    reason: codes('DUPLICATE_FALLBACK', 'CHECK_DEADLINE', 'MALFORMED_FALLBACK', 'REPORTED_URGENT',
      'REPORTED_ROUTINE', 'UNSCOPED_INTAKE')
  }),
  manufacturing: Object.freeze({
    decision: codes('REVIEW', 'BLOCKED', 'HOLD', 'SHORT', 'RESERVED'),
    reason: codes('MALFORMED_RESERVATION', 'DUPLICATE_RESERVATION', 'AMBIGUOUS_LOT', 'UNKNOWN_LOT',
      'SKU_MISMATCH', 'QUALITY_FAIL', 'QUALITY_HOLD', 'QUALITY_UNKNOWN', 'AMBIGUOUS_INVENTORY',
      'UNKNOWN_INVENTORY', 'UNKNOWN_LOT_INVENTORY', 'EARLIER_SHORTAGE', 'INSUFFICIENT_INVENTORY',
      'ALLOCATED')
  })
});

const UNRECOGNIZED = Object.freeze({ decision: 'REVIEW', reason: 'UNRECOGNIZED_CODE' });
// The supervisor intake alert is an anonymous signal about records whose owner
// is unknown. It is always reported with this fixed shape, never copied.
const INTAKE_ALERT = Object.freeze({ decision: 'URGENT', reason: 'UNSCOPED_INTAKE' });

const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const read = (o, k) => (own(o, k) ? Object.getOwnPropertyDescriptor(o, k).value : undefined);

function item(raw, allowed, supervisor) {
  const out = {};
  for (const key of ['decision', 'reason']) {
    const value = read(raw, key);
    if (value === undefined || value === null) continue; // absent: omit
    if (typeof value !== 'string' || !allowed[key].includes(value)) return { ...UNRECOGNIZED };
    out[key] = value;
  }
  if (out.reason === 'UNSCOPED_INTAKE') {
    // Conservative: only a supervisor may see the alert, and always as urgent
    // triage whatever decision accompanied it.
    return supervisor ? { ...INTAKE_ALERT } : null;
  }
  return out;
}

function context(input, principal) {
  const data = shift.evidence(input, principal); // fresh, every call; throws on denial
  const supervisor = read(principal, 'role') === 'supervisor';
  const groups = [];
  for (const group of Array.isArray(read(data, 'groups')) ? data.groups : []) {
    const name = read(group, 'name');
    if (typeof name !== 'string' || !own(ALLOWED, name)) continue; // unknown group: drop
    const items = read(group, 'items');
    groups.push({
      name,
      items: Array.isArray(items) ? items.map(raw => item(raw, ALLOWED[name], supervisor)).filter(Boolean) : []
    });
  }
  return { groups };
}

module.exports = Object.freeze({ context, ALLOWED, UNRECOGNIZED, INTAKE_ALERT });
