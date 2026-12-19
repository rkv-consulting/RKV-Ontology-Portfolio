'use strict';
// Offline C1. A manifest establishes completeness, never customer ownership.
// The bindings input must be independent of the supplied exports.
const {registry, OwnershipConflict} = require('./ownership.cjs');
const {validId} = require('../integrations/feeds/read.cjs');
const {digest} = require('../integrations/http/pair.cjs');
const {isDeepStrictEqual} = require('node:util');

function quarantine(reason) {
  return {status:'QUARANTINED',reason, reviews:[], holds:[],affected:null, exposedCents:null,revision:null};
}
function matches(ids,rows,key) {
  if (!Array.isArray(ids)||!ids.length||!Array.isArray(rows)||rows.length!==ids.length) return false;
  const expected = new Set(ids);
  if (expected.size!==ids.length || !ids.every(validId)) return false;
  for(const r of rows)if(r?.tenant!=='demo'||!expected.delete(r[key]))return false;
  return expected.size===0;
}
function assessOrders({orders,accounts,manifest,bindings,at,resource='R1',hours=24}={}) {
  if(!Number.isSafeInteger(at)||!Number.isSafeInteger(hours)||hours<0||hours>336||!validId(resource))
    throw Error('Invalid test clock, delay or resource');
  if(manifest?.tenant!=='demo'||!matches(manifest.commitments,orders,'id')||!matches(manifest.accounts,accounts,'customer'))
    return quarantine('INCOMPLETE_OR_INVALID_EXPORT');
  const tickets=new Map();
  for(const r of accounts){
    if(typeof r.ticket!=='boolean')return quarantine('INVALID_TICKET');
    tickets.set(r.customer,r.ticket);
  }
  if(!Array.isArray(bindings))return quarantine('MISSING_OWNERSHIP');
  let authority;
  try { authority=registry(bindings)(at) }
  catch(e){return quarantine(e instanceof OwnershipConflict?'MISSING_OWNERSHIP':'INVALID_OWNERSHIP')}
  // Check every link before grouping, including excluded records.
  for(const o of orders){
    if(!tickets.has(o.customer)||authority.links.get(o.id)!==o.customer)return quarantine('OWNER_MISMATCH');
    if(!validId(o.resource)||!['open','cancelled','completed'].includes(o.state)||
       ![o.amount,o.planned,o.due].every(n=>Number.isSafeInteger(n)&&n>=0)||
       !Number.isSafeInteger(o.planned+hours)||o.amount>1e10)return quarantine('INVALID_ORDER');
  }
  const groups=new Map();
  let affected=0,exposedCents=0;
  for(const o of orders){
    if(o.state!=='open'||o.resource!==resource||o.planned>o.due||o.planned+hours<=o.due)continue;
    if(!groups.has(o.customer))groups.set(o.customer,{customer:o.customer,orderIds:[],exposureCents:0});
    const g=groups.get(o.customer);
    g.orderIds.push(o.id);
    g.exposureCents+=o.amount;
    exposedCents+=o.amount;
    if(!Number.isSafeInteger(exposedCents))return quarantine('INVALID_TOTAL');
    affected++;
  }
  const reviews=[],holds=[];
  for(const g of groups.values()){
    g.orderIds.sort();
    if(tickets.get(g.customer))holds.push({...g,reason:'OPEN_TICKET'});
    // Four percent must strictly exceed twelve dollars. Compare in exact cents.
    else if(BigInt(g.exposureCents)*4n<=120000n)holds.push({...g,reason:'INSUFFICIENT_BENEFIT'});
    else reviews.push(g);
  }
  const revision=digest({orders,accounts,manifest,resource,hours,authority:authority.revision});
  return {status:'READY',reviews,holds,affected,exposedCents,revision,validUntil:authority.expires};
}
function checkReview(input,prior,customer){
  const current=assessOrders(input);
  if(current.status!=='READY'||prior?.status!=='READY'||prior.revision!==current.revision||
     !isDeepStrictEqual(prior.reviews,current.reviews))throw Error('Stale or unverified ownership review');
  const review=current.reviews.find(r=>r.customer===customer);
  if(!review)throw Error('No eligible review');
  return review;
}
module.exports={assessOrders,checkReview};
