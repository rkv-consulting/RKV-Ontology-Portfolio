'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {assessSiteVisits} = require('../adapters/site-visits.cjs');

const east = {tenant:'demo',siteId:'A',region:'East',owner:'Kim',timeZone:'America/New_York',
  capacity:1,resources:['T','Idle']};
const nearby = {...east,siteId:'B',owner:'Lee',capacity:25,resources:['T','Local']};
const west = {...east,siteId:'C',region:'West',owner:'Sam',timeZone:'America/Phoenix'};
const visit = {tenant:'demo',siteId:'A',visitId:'V1',customerId:'C1',technicianId:'T',
  status:'scheduled',technicianAvailable:false,coverage:'partial',ticketOpen:false,
  plannedAt:'2026-11-01T05:00:00.000Z',dueAt:'2026-11-01T06:00:00.000Z',amountCents:80000};
const input = {tenant:'demo',origin:'2026-11-01T00:00:00.000Z',incident:'crew1',resource:'T',
  hours:2,asOf:Date.parse('2026-11-01T04:00:00.000Z'),validUntil:Date.parse(visit.plannedAt),
  siteId:'A',region:'East',sites:[east,nearby,west],visits:[
    visit,{...visit,visitId:'V2',customerId:'C2',amountCents:125000},
    {...visit,siteId:'B',ticketOpen:true,amountCents:900000},
    {...visit,siteId:'C',amountCents:100000}
  ]};
const run = patch=>assessSiteVisits(structuredClone({...input,...patch}));
const selected = result=>result.assessment.forecast.cases.filter(c=>c.eligible).map(c=>c.customer);

test('one site counts UTC elapsed hours through the repeated local hour',()=>{
  const request = structuredClone({...input,sites:[east],visits:[visit]});
  const before = structuredClone(request);
  const {site,assessment} = assessSiteVisits(request);
  assert.deepEqual(request,before);
  assert.deepEqual(site,{siteId:'A',region:'East',owner:'Kim',timeZone:'America/New_York',capacity:1});
  assert.deepEqual(assessment.context.pin.site,site);
  assert.equal(assessment.context.policy.capacity,1);
  const [c] = assessment.forecast.cases;
  assert.deepEqual([c.customer,c.orderIds,c.exposureCents,c.netCents,c.eligible],['C1',['V1'],80000,200,true]);
  assert.equal(c.items[0].deadline,visit.dueAt);
  assert.equal(run({...request,hours:1}).assessment.forecast.lateOrders,0);
});

test('same visit, technician and customer IDs across sites never mix tickets or money',()=>{
  const a = run(), b = run({siteId:'B'}), c = run({siteId:'C',region:'West'});
  assert.deepEqual([a,b,c].map(r=>r.assessment.forecast.exposedCents),[205000,900000,100000]);
  assert.deepEqual([a,b,c].map(r=>r.assessment.forecast.lateOrders),[2,1,1]);
  assert.deepEqual([a,b,c].map(selected),[['C2'],[],['C1']]);
  assert.match(b.assessment.forecast.cases[0].reason,/ticket/i);
  assert.deepEqual(a.assessment.forecast.cases.map(c=>c.netCents),[2000,200]);
  assert.deepEqual(run({resource:'Idle'}).assessment.forecast.cases,[]);
});

test('site limits only constrain eligible work and never reduce measured exposure',()=>{
  for (const [capacity,ids] of [[0,[]],[1,['C2']],[2,['C2','C1']],[25,['C2','C1']]]) {
    const result = run({sites:[{...east,capacity},nearby,west]});
    assert.deepEqual(selected(result),ids);
    assert.equal(result.assessment.forecast.exposedCents,205000);
    assert.equal(result.assessment.context.policy.capacity,capacity);
  }
});

test('fingerprints change with site identity, owner, zone, region or capacity on identical input',()=>{
  const fingerprint = patch=>{
    const site = {...east,...patch};
    return run({siteId:site.siteId,region:site.region,sites:[site],
      visits:[{...visit,siteId:site.siteId}]}).assessment.fingerprint;
  };
  const baseline = fingerprint({});
  assert.equal(fingerprint({}),baseline);
  for (const patch of [{siteId:'Z'},{owner:'Lee'},{region:'West'},
    {timeZone:'America/Chicago'},{capacity:2}]) assert.notEqual(fingerprint(patch),baseline);
});

test('site scope is required and technician registration is local to the requested site',()=>{
  for (const patch of [{tenant:'other'},{region:'West'},{region:undefined},{siteId:'unknown'},
    {siteId:undefined},{resource:'Local'},{resource:undefined},{incident:undefined},{hours:undefined},
    {validUntil:input.asOf},{sites:[]},{sites:null},{visits:undefined}])
    assert.throws(()=>run(patch),JSON.stringify(patch));
});

test('reject invalid site records even when a different site is requested',()=>{
  const bad = [{siteId:'A'},{siteId:'_bad'},{region:'bad name'},{tenant:'foreign'},
    {owner:'not an ID'},{timeZone:'Imaginary/City'},{capacity:-1},{capacity:26},{capacity:1.1},
    {capacity:'1'},{resources:['T','T']},{resources:['T','bad id']},{resources:'T'}];
  for (const key of Object.keys(nearby)) bad.push({[key]:undefined});
  for (const patch of bad) {
    assert.throws(()=>run({sites:[east,{...nearby,...patch},west]}),Object.keys(patch).join(','));
  }
});

test('even cancelled visits at non-selected sites must be valid, consistent and registered',()=>{
  const cancelled = {...visit,siteId:'B',status:'cancelled',ticketOpen:true,visitId:'V3'};
  const bad = [{tenant:'other'},{siteId:'unknown'},{siteId:undefined},{technicianId:'Idle'},
    {visitId:'V1'},{ticketOpen:false},{amountCents:2.5},{dueAt:'bad'},{coverage:'unknown'}];
  for (const patch of bad)
    assert.throws(()=>run({visits:[...input.visits,{...cancelled,...patch}]}),JSON.stringify(patch));
});
