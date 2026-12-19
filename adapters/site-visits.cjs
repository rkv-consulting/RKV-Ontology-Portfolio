'use strict';
// Offline preview only. A site's roster and capacity are local to this call.
const {validId} = require('../integrations/feeds/read.cjs');
const {mapVisits, assessVisits} = require('./visits.cjs');

const required = ['tenant', 'siteId', 'region', 'owner', 'timeZone', 'capacity', 'resources'];

function checkZone(timeZone) {
  // Intl also accepts numeric offsets. We require a named zone for display.
  if (typeof timeZone !== 'string' || !/^[A-Za-z]/.test(timeZone))
    throw Error('Expected an IANA time zone');
  new Intl.DateTimeFormat('en', {timeZone});
}

function assessSiteVisits({tenant, origin, asOf, validUntil, incident, resource, hours,
  siteId, region, sites, visits}) {
  if (tenant !== 'demo' || !validId(siteId) || !validId(region) || !validId(resource))
    throw Error('Invalid demo tenant, site, region or technician resource');
  if (!Array.isArray(sites) || !Array.isArray(visits)) throw Error('Expected sites and visits arrays');
  const bySite = new Map();
  for (const entry of sites) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        !required.every(k => Object.hasOwn(entry, k)) || entry.tenant !== tenant)
      throw Error('Invalid site record or tenant');
    const {siteId, region, owner, timeZone, capacity, resources} = entry;
    if (![siteId, region, owner].every(validId) || bySite.has(siteId))
      throw Error('Invalid or duplicate site, region or owner');
    if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > 25)
      throw Error('Invalid site capacity');
    checkZone(timeZone);
    if (!Array.isArray(resources) || ![...resources].every(validId) ||
        new Set(resources).size !== resources.length) throw Error('Invalid site roster');
    const site = Object.freeze({siteId, region, owner, timeZone, capacity});
    bySite.set(siteId, {site, roster:new Set(resources), visits:[]});
  }
  const target = bySite.get(siteId);
  if (!target || target.site.region !== region || !target.roster.has(resource))
    throw Error('Unregistered site, region or technician resource');

  // Partition before checking visit IDs and ticket consistency. Different
  // sites may reuse all identifiers below siteId, including technician IDs.
  for (const visit of visits) {
    if (!visit || !Object.hasOwn(visit, 'siteId')) throw Error('Missing visit site');
    const group = bySite.get(visit.siteId);
    if (!group || !group.roster.has(visit.technicianId))
      throw Error('Unknown site or technician in visit');
    group.visits.push(visit);
  }
  // Validate other sites in full, even if their rows never enter this forecast.
  for (const group of bySite.values()) {
    if (group !== target) mapVisits(group.visits, tenant, origin);
  }
  const assessment = assessVisits({tenant, origin, asOf, validUntil, incident, resource,
    hours, resources:[...target.roster], visits:target.visits}, target.site);
  return {site:target.site, assessment};
}

module.exports = {assessSiteVisits};
