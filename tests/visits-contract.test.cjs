'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mapVisits, assessVisits} = require('../adapters/visits.cjs');
const fixture = require('../examples/visits/case.json');
const {tenant, origin, visits} = fixture.input;
const {resource, incident, overrides} = fixture.scenario;
const {asOf, validUntil} = fixture.assessment;
const run = patch => assessVisits({
  visits, tenant, origin, incident, resource, hours:overrides.hours, asOf, validUntil, ...patch
});

function summary({forecast}) {
  const selected = forecast.cases.filter(c=>c.eligible);
  return {
    affectedVisits:forecast.lateOrders,
    exposureCents:forecast.exposedCents,
    eligibleCustomers:selected.map(c=>c.customer),
    heldCustomers:forecast.cases.filter(c=>!c.eligible).map(c=>c.customer),
    estimatedNetOnSelectedCents:selected.reduce((sum,c)=>sum+c.netCents,0)
  };
}

test('visits map partial coverage across midnight, retain ticket flags and preserve source order',()=>{
  const copy = structuredClone(visits);
  assert.deepEqual(mapVisits(copy,tenant,origin),fixture.expectedRows);
  assert.deepEqual(copy,visits);
  assert.deepEqual(mapVisits(copy.reverse(),tenant,origin),fixture.expectedRows.toReversed());
  assert.deepEqual(mapVisits([],tenant,origin),[]);
  assert.deepEqual(mapVisits(visits.slice(6),tenant,origin),[]);
  assert.deepEqual(mapVisits([visits[4]],tenant,origin),[]);
});

test('visits validate cents, ID and time at the exact allowed limits',()=>{
  const atOrigin = {...visits[0], plannedAt:origin, dueAt:origin, amountCents:0};
  const id = 'V' + '_'.repeat(49);
  const rows = mapVisits([atOrigin,{...atOrigin,visitId:id,amountCents:10000000000}],tenant,origin);
  assert.deepEqual(rows.map(v=>[v.id,v.amount,v.planned,v.due]),[['V1',0,0,0],[id,10000000000,0,0]]);
});

test('visits reject malformed fields and foreign or duplicate visits before filtering',()=>{
  const cancelled = visits[6];
  const invalid = [
    {tenant:'other'}, {visitId:'V1'}, {visitId:'V'.repeat(51)}, {visitId:'_id'},
    {customerId:'A/B'}, {technicianId:10}, {technicianAvailable:1}, {ticketOpen:'false'},
    {coverage:'unknown'}, {status:'working'}, {amountCents:1.1}, {amountCents:'100'},
    {amountCents:-1}, {amountCents:10000000001}, {amountCents:Infinity},
    {plannedAt:'2026-12-20T23:00:00Z'}, {dueAt:'2026-12-21T01:00:00.000+00:00'},
    {plannedAt:'2026-12-20T22:30:00.000Z'}, {dueAt:'2026-12-21T01:00:01.000Z'},
    {plannedAt:'2026-12-19T23:00:00.000Z'}, {dueAt:origin},
    {dueAt:'2027-02-29T00:00:00.000Z'}
  ];
  for (const fields of invalid) {
    const batch = [visits[0],{...cancelled,...fields}];
    assert.throws(()=>mapVisits(batch,tenant,origin),JSON.stringify(fields));
  }
  assert.throws(()=>mapVisits([cancelled,cancelled],tenant,origin));
  for (const bad of [null,{},[null],Array(1)]) assert.throws(()=>mapVisits(bad,tenant,origin));
  assert.throws(()=>mapVisits([], 'bad tenant', origin));
  assert.throws(()=>mapVisits([],tenant,'2026-12-20'));
});

test('visits block contradictory customer ticket flags even on excluded work',()=>{
  for (const status of ['scheduled','completed']) {
    const conflict = {...visits[0], visitId:'new', status, ticketOpen:true};
    const batch = [visits[0],conflict];
    assert.throws(()=>mapVisits(batch,tenant,origin));
    assert.throws(()=>run({visits:batch}));
  }
});

test('service assessment selects C1 only, with separate ticket and economics holds',()=>{
  const result = run();
  assert.deepEqual(summary(result),fixture.expectedForecast);
  assert.equal(result.context.sector,'service');
  assert.equal(result.context.owner,'Service manager');
  assert.equal(result.context.incident,incident);
  assert.equal(result.context.resource,resource);
  assert.deepEqual(result.forecast.cases.map(c=>c.orderIds),[['V1'],['V2'],['V3']]);
  assert.match(result.forecast.cases[1].reason,/ticket/i);
  assert.match(result.forecast.cases[2].reason,/cost/i);
  assert.equal(run().fingerprint,result.fingerprint);
  assert.notEqual(run({incident:'new'}).fingerprint,result.fingerprint);
});

test('service forecasts respond to technician choice, delay, deadline equality and the review cutoff',()=>{
  for (const {hours,...expected} of fixture.expectedSensitivity) {
    assert.deepEqual(summary(run({hours})),expected,'delay '+hours);
  }
  assert.deepEqual(summary(run({resource:'TECH2'})),{
    affectedVisits:1,exposureCents:140000,eligibleCustomers:['C6'],heldCustomers:[],
    estimatedNetOnSelectedCents:2600
  });
  const cutoff = Date.parse('2026-12-20T22:45:00.000Z');
  assert.deepEqual(summary(run({asOf:cutoff-1})).eligibleCustomers,['C1']);
  assert.deepEqual(summary(run({asOf:cutoff})).eligibleCustomers,[]);
});

test('group before applying the $30 service review cost and hold exact break-even',()=>{
  // Each visit alone falls below the review cost. Together $800 × 4% - $30 = $2.
  const first = {...visits[0],amountCents:40000};
  const next = {...first,visitId:'next'};
  const result = run({visits:[first,next]});
  assert.deepEqual(summary(result),{
    affectedVisits:2,exposureCents:80000,eligibleCustomers:['C1'],heldCustomers:[],
    estimatedNetOnSelectedCents:200
  });
  assert.deepEqual(result.forecast.cases[0].orderIds,['V1','next']);
  const atCost = run({visits:[first,{...next,amountCents:35000}]});
  assert.equal(atCost.forecast.cases[0].netCents,0);
  assert.equal(atCost.forecast.cases[0].eligible,false);
});

test('assessment requires explicit scope, integer delay and a safe live clock',()=>{
  for (const patch of [
    {resource:undefined}, {resource:''}, {resource:'bad scope'}, {hours:undefined},
    {hours:1.5}, {hours:-1}, {hours:337}, {hours:'4'}, {incident:undefined}, {incident:''},
    {tenant:'other',visits:[]}, {asOf:undefined}, {asOf:NaN}, {asOf:asOf+0.5},
    {validUntil:undefined}, {validUntil:Infinity}, {validUntil:asOf}, {validUntil:asOf-1}
  ]) assert.throws(()=>run(patch),'invalid '+Object.keys(patch).join(','));
});

test('unknown technician IDs block while a confirmed empty schedule is allowed',()=>{
  assert.throws(()=>run({resource:'TEHC1'}),/Unverified/);
  assert.throws(()=>run({visits:[]}),/Unverified/);
  assert.throws(()=>run({resources:['TECH1']}),/Unverified/);
  assert.throws(()=>run({resources:['TECH1','TECH1']}),/roster/);
  assert.equal(run({visits:[],resources:['TECH1']}).forecast.lateOrders,0);
  assert.equal(run({visits:[visits[4]]}).forecast.lateOrders,0);
});
