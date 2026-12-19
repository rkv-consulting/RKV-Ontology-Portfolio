'use strict';
// The pilot consumes the verified feed contract. /version is a compact,
// source-owned projection, only trusted on the immutable mock endpoints.
const {OwnershipConflict}=require('../../lab/ownership.cjs');
const {isDeepStrictEqual} = require('node:util');
const {readFeed,isIso,validId,FeedProblem} = require('../feeds/read.cjs');
const {verifyPair} = require('../feeds/verify.cjs');
const {withReadBudget} = require('./transport.cjs');
const {assess} = require('./preview.cjs');
const {digest} = require('./pair.cjs');

function metadata(m) {
  const {feed,tenant,snapshot_id,batch_id,captured_at,time_origin,expected_count,content_sha256}=m;
  return {feed,tenant,snapshot_id,batch_id,captured_at,time_origin,expected_count,content_sha256,
    ...(feed==='orders' && {expected_total_cents:m.expected_total_cents})};
}

function checkClock(pin,now,ageMs,skewMs) {
  const timestamps=[pin.orders,pin.support].map(x=>Date.parse(x.captured_at));
  const end=Math.min(...timestamps)+ageMs;
  if(!Number.isSafeInteger(now) || timestamps.some(t=>!Number.isFinite(t) || t>now) ||
      Math.abs(timestamps[0]-timestamps[1])>skewMs || now>=end)
    throw Error('Expired, skewed or future source capture');
  return end;
}

// Only these deterministic source rejections are counted. Transient transport
// faults, clock and freshness failures stay uncounted.
const CHECKSUM=new Set(['content_mismatch','total_mismatch']);
const MALFORMED=new Set(['invalid_record','invalid_manifest','invalid_page','invalid_response',
  'duplicate_record','missing_account','missing_record','unexpected_record','too_many_records','repeated_cursor']);
function rejectionReason(error) {
  if(error instanceof OwnershipConflict) return 'ownership_conflict';
  if(error instanceof FeedProblem && CHECKSUM.has(error.code)) return 'checksum_mismatch';
  if(error instanceof FeedProblem && MALFORMED.has(error.code)) return 'malformed_feed';
  return null;
}

function validateAuthority(ownership) {
  if(!(ownership instanceof Map) || !ownership.size || ownership.size>10000 ||
    [...ownership].some(([id,customer])=>!validId(id)||!validId(customer)))
    throw Error('Expected a separate trusted order-to-customer control');
  return new Map(ownership);
}

// Bind this reader to one authorized source pair and independent ownership
// extract. A new control, changed records or policy requires fresh evidence.
function createSync({orders,support,store,ownership,clock=Date.now,scenario={},token,
  ageMs=3600000,skewMs=300000,timeout=1500,budgetMs=15000}) {
  if(![ageMs,skewMs].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=3600000) || !ageMs)
    throw Error('Invalid freshness or skew limit');
  const sources=[orders,support];
  if(sources.some(s=>typeof s!=='string'||!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(s)) || orders===support)
    throw Error('Expected two different local sources');
  const names=['orders','support'];
  const resolve=typeof ownership==='function' ? ownership : null;
  const fixed=resolve ? null : validateAuthority(ownership);
  function authority() {
    if(!resolve) return {links:fixed,expires:Infinity};
    const {links,expires,revision}=resolve(clock());
    if(!Number.isSafeInteger(expires)||expires<=clock()||!validIdDigest(revision))
      throw Error('Invalid owner evidence');
    return {links:validateAuthority(links),expires,revision};
  }
  function validIdDigest(value) { return typeof value==='string' && /^[a-f0-9]{64}$/.test(value); }
  function identity({links,revision}) {
    // A resolver may reuse a revision even when the effective assignments change.
    const assignments=[...links].sort(([a],[b])=>a.localeCompare(b,'en'));
    return digest(revision ? {revision,assignments} : assignments);
  }
  const config=structuredClone(scenario);
  let memory=null;
  let inFlight;
  const stats={imports:0,versionChecks:0,hit:0,reloaded:0};
  const budget={timeout,budgetMs,maxBytes:2*1024*1024,token};
  async function versions(get) {
    stats.versionChecks++;
    const out=await Promise.all(sources.map(s=>get(s+'/version')));
    for (const [i,v] of out.entries()) {
      if(v?.fast_path!==true || v.feed!==names[i] || v.tenant!=='demo')
        throw Error('Unsafe or unsupported source version. Stop dispatch.');
    }
    return out.map(metadata);
  }
  async function importFull(get,{links,expires},linkDigest) {
    const feeds=await Promise.all(names.map((name,i)=>readFeed(name,sources[i],
      {pageSize:100,maxPageRecords:100,maxRecords:10000,getJson:get})));
    const pin={tenant:'demo',linkDigest,orders:metadata(feeds[0].manifest),support:metadata(feeds[1].manifest),
      time_origin:feeds[0].manifest.time_origin,
      captured_at:feeds.map(f=>f.manifest.captured_at).sort().at(-1)};
    const {rows}=verifyPair(...feeds,{tenant:'demo',asOf:new Date(clock()),
      maxAgeHours:ageMs/3600000,maxSkewMinutes:skewMs/60000});
    for(const {items,manifest} of feeds) {
      if(items.some(item=>!isIso(item.updated_at) || item.updated_at>manifest.captured_at))
        throw Error('Invalid source modification time');
    }
    if(rows.length!==links.size || rows.some(row=>links.get(row.id)!==row.customer))
      throw new OwnershipConflict('Ownership mismatch. Quarantine order assignments.');
    if(!isDeepStrictEqual(await versions(get),[pin.orders,pin.support]))
      throw Error('Sources changed before publication');
    const asOf=clock(),validUntil=Math.min(expires,checkClock(pin,asOf,ageMs,skewMs));
    return {pin,rows,asOf,validUntil};
  }
  async function refresh() {
    try { return await attempt(); }
    catch(error) {
      // SQLite records synchronously. An optional recorder must never delay
      // or replace the original block or deferral, even if it rejects.
      try {
        const reason=rejectionReason(error);
        if(reason) Promise.resolve(store.recordRejection?.(reason)).catch(()=>{});
      } catch {}
      throw error;
    }
  }
  async function attempt() {
    const binding=authority(),linkDigest=identity(binding);
    const head=store.current('demo');
    const prior=head ? (memory?.version===head?memory.pair:store.load('demo',head)) : null;
    if(head && memory?.version!==head) stats.reloaded++;
    const useCache=prior && prior.pin.linkDigest===linkDigest;
    const pair=await withReadBudget(budget,async get=>{
      if(useCache) {
        const v=await versions(get);
        if(isDeepStrictEqual(v,[prior.pin.orders,prior.pin.support])) {
          const end=Math.min(binding.expires,checkClock(prior.pin,clock(),ageMs,skewMs));
          if(prior.validUntil!==end) throw Error('Policy changed. Refresh source versions.');
          stats.hit++;
          return prior;
        }
      }
      return importFull(get,binding,linkDigest);
    });
    if(resolve && identity(authority())!==linkDigest) throw new OwnershipConflict('Ownership changed during read');
    const version=pair===prior?head:store.publish(pair);
    if(pair!==prior) stats.imports++;
    if(store.current('demo')!==version) throw Error('Concurrent snapshot superseded this decision');
    memory={pair,version};
    return memory;
  }
  async function read() {
    // Coalesce simultaneous checks while a read is active. Each subsequent
    // dispatch still obtains a new source check, including after a restart.
    inFlight ??= refresh().finally(()=>{inFlight=undefined;});
    const {pair,version}=await inFlight;
    const asOf=clock();
    checkClock(pair.pin,asOf,ageMs,skewMs);
    if(resolve && (identity(authority())!==pair.pin.linkDigest || asOf>=pair.validUntil))
      throw new OwnershipConflict('Ownership expired');
    if(store.current('demo')!==version) throw Error('Superseded decision');
    // Isolate the returned evidence from the private cache.
    return {...assess({...pair,pin:structuredClone(pair.pin),asOf},config),version};
  }
  return {read,metrics:()=>({...stats})};
}
module.exports={createSync};
