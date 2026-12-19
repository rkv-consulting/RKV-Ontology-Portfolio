'use strict';
// Offline field-service input for the existing decision engine. No writes.
const {validId, isIso} = require('../integrations/feeds/read.cjs');
const {assess} = require('../integrations/http/preview.cjs');
const HOUR = 3600000;
const fields = ['tenant', 'visitId', 'customerId', 'technicianId', 'status',
  'technicianAvailable', 'coverage', 'plannedAt', 'dueAt', 'amountCents', 'ticketOpen'];

function offset(value, origin) {
  if (!isIso(value)) throw Error('Expected a canonical UTC visit timestamp');
  const ms = Date.parse(value) - origin;
  // The engine accepts hours up to 1e9. Reject imprecise or partial hours.
  if (!Number.isSafeInteger(ms) || ms < 0 || ms % HOUR || ms / HOUR > 1e9)
    throw Error('Expected a nonnegative whole-hour offset within engine range');
  return ms / HOUR;
}

function mapVisits(visits, tenant, origin) {
  if (!Array.isArray(visits) || !validId(tenant) || !isIso(origin))
    throw Error('Expected a visit array, tenant and canonical UTC origin');
  const start = Date.parse(origin);
  const ids = new Set(), tickets = new Map(), rows = [];
  for (const visit of visits) {
    if (!visit || typeof visit !== 'object' || Array.isArray(visit) ||
        !fields.every(key => Object.hasOwn(visit, key)))
      throw Error('Invalid visit record or missing fields');
    const {visitId:id, customerId:customer, technicianId:resource, amountCents:amount,
      ticketOpen:ticket, technicianAvailable, status, coverage, plannedAt, dueAt} = visit;
    if (visit.tenant !== tenant) throw Error('Wrong visit tenant');
    if (!validId(id) || !validId(customer) || !validId(resource)) throw Error('Invalid visit identifiers');
    if (ids.has(id)) throw Error('Duplicate visit ID');
    ids.add(id);
    if (!['scheduled','completed','cancelled'].includes(status) ||
        !['none','partial','full'].includes(coverage))
      throw Error('Invalid visit status or coverage');
    if (typeof ticket !== 'boolean' || typeof technicianAvailable !== 'boolean')
      throw Error('Expected boolean ticket and availability flags');
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1e10)
      throw Error('Invalid visit amount in cents');
    const planned = offset(plannedAt, start), due = offset(dueAt, start);
    if (planned > due) throw Error('Visit due before planned time');
    // Ticket status is per customer across the entire input, even excluded jobs.
    if (tickets.has(customer) && tickets.get(customer) !== ticket)
      throw Error('Conflicting ticket status for a customer');
    tickets.set(customer, ticket);
    if (status !== 'scheduled' || technicianAvailable || coverage === 'full') continue;
    rows.push({tenant, id, customer, resource, planned, due, amount, state:'open', ticket});
  }
  return rows;
}

// Both clock values are UTC epoch milliseconds from the caller's test clock.
// Never let the commerce defaults choose a technician, incident or delay.
function assessVisits({visits, tenant, origin, resource, hours, asOf, validUntil, incident, resources}, site) {
  if (tenant !== 'demo') throw Error('Field-service assessment requires the demo tenant');
  if (!validId(resource)) throw Error('Explicit technician resource required');
  if (!validId(incident)) throw Error('Explicit incident ID required');
  if (!Number.isSafeInteger(hours) || hours < 0 || hours > 336)
    throw Error('Expected delay hours in the range 0 to 336');
  if (![asOf, validUntil].every(t => Number.isSafeInteger(t) && Number.isFinite(new Date(t).getTime())) ||
      asOf >= validUntil)
    throw Error('Invalid or expired assessment window');
  const rows = mapVisits(visits, tenant, origin);
  // Without a separate roster, only a technician present in this input
  // (even on excluded work) can be distinguished from a mistyped ID.
  if(resources!==undefined && (!Array.isArray(resources) ||
    ![...resources].every(validId) || new Set(resources).size!==resources.length))
    throw Error('Invalid technician roster');
  const known = resources ? new Set(resources) : new Set(visits.map(v=>v.technicianId));
  if(!known.has(resource) || visits.some(v=>!known.has(v.technicianId)))
    throw Error('Unverified technician. Confirm the roster before reporting impact.');
  const pin = {time_origin:origin}, overrides = {hours};
  // The site adapter supplies its validated scope before assess hashes the evidence.
  if (site !== undefined) {
    pin.site = site;
    overrides.capacity = site.capacity;
  }
  return assess({rows, pin, asOf, validUntil}, {sector:'service', resource, incident, overrides});
}

module.exports = {mapVisits, assessVisits};
