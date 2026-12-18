'use strict';
const {readPair,digest} = require('./pair.cjs');
const model = require('../../demo/core.js');

const HOUR = 3600000;
const REVIEW_MS = 15*60000;

// Values are cents. Use exact integer millionths for the threshold.
// Round only the displayed benefit, half up for nonnegative gross.
function economics(amount,policy) {
  const gross = BigInt(amount)*BigInt(policy.risk)*BigInt(policy.margin)*BigInt(policy.recovery);
  const cost = BigInt(policy.cost)*100n;
  return {positive:gross > cost*1000000n, netCents:Number((gross+500000n)/1000000n-cost)};
}
function assess({rows,pin,asOf,validUntil}, {
  incident='hub-001',resource='R1',sector='commerce',overrides={}
}={}) {
  if (typeof incident!=='string' || !/^[a-zA-Z0-9_-]{1,60}$/.test(incident)) throw Error('Invalid incident');
  const policy = model.defaults(sector);
  for (const [key,value] of Object.entries(overrides)) {
    if (!Object.hasOwn(policy,key)) throw Error('Unknown policy input');
    policy[key]=value;
  }
  const data=model.analyze(rows,policy.hours,'demo',resource);
  const historical=model.plan(data,policy); // validates every policy input
  const origin=Date.parse(pin.time_origin);
  const time=h=>origin+h*HOUR;
  const expired = data.impacted.flatMap(g=>g.items).filter(item=>time(item.due)<=asOf).length;
  // A separate operational backlog catches open orders even if the modeled
  // disruption did not cause the miss. This is never an automatic dispatch.
  const overdueOpen=rows.filter(r=>r.resource===resource && r.state==='open' && time(r.due)<=asOf)
    .map(r=>r.id);
  let slots=policy.capacity;
  // Keep a customer's linked orders together. Splitting a group requires a
  // separate dispatch policy. Route mixed windows to a person for triage.
  const cases=data.impacted.map(g=>{
    const {positive,netCents}=economics(g.exposure,policy);
    const cutoff = Math.min(validUntil,...g.items.map(x=>time(Math.min(x.planned,x.due))-REVIEW_MS));
    let reason, eligible=false;
    if (asOf>=cutoff) reason=g.items.some(x=>asOf<Math.min(validUntil,time(Math.min(x.planned,x.due))-REVIEW_MS))
      ? 'Mixed deadlines. Ask operations to split out the orders still recoverable.'
      : 'Prevention window closed. Reconcile open work with operations.';
    else if (g.ticket) reason='Open ticket. Check whether it covers this incident and these orders.';
    else if (!positive) reason='Estimated contribution does not exceed review cost.';
    else if (!slots) reason='No review capacity left.';
    else {
      eligible=true;
      slots--;
      reason='Positive modeled benefit and time for review. Manager approval required.';
    }
    return {customer:g.customer,orderIds:g.items.map(x=>x.id),exposureCents:g.exposure,
      netCents,reason,eligible,cutoff,items:g.items.map(x=>({...x,
        deadline:new Date(time(x.due)).toISOString()}))};
  });
  const context={tenant:'demo',version:'review-v2',incident,resource,sector,
    owner:model.profiles[sector].owner,policy,reviewMs:REVIEW_MS,pin};
  const historicalView={lateOrders:data.affected,customers:data.impacted.map(g=>g.customer),
    exposedCents:data.exposure,expired,simulatedTasks:historical.selected.map(g=>g.customer)};
  return {asOf,context,historical:historicalView,overdueOpen,
    forecast:{lateOrders:data.affected,exposedCents:data.exposure,cases},
    fingerprint:digest({context,cases,overdueOpen})};
}

async function preview(options) {
  return assess(await readPair(options),options.scenario);
}
module.exports={preview,assess,economics};
