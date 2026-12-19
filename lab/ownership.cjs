'use strict';
const {validId}=require('../integrations/feeds/read.cjs');
const {digest}=require('../integrations/http/pair.cjs');

class OwnershipConflict extends Error {}

// Effective intervals are UTC milliseconds, inclusive start, exclusive end.
// Registry input is supplied independently of the feed manifests.
function registry(records) {
  const byOrder=new Map();
  for(const record of records) {
    const {tenant,id,customer,revision,from,to}=record;
    if(tenant!=='demo'||![id,customer,revision].every(validId)||
       ![from,to].every(Number.isSafeInteger)||from>=to) throw Error('Invalid owner binding');
    if(!byOrder.has(id)) byOrder.set(id,[]);
    byOrder.get(id).push({customer,revision,from,to});
  }
  for(const history of byOrder.values()) {
    history.sort((a,b)=>a.from-b.from);
    if(history.some((r,i)=>i && history[i-1].to>r.from) ||
       new Set(history.map(r=>r.revision)).size!==history.length) throw Error('Ambiguous owner history');
  }
  return function resolve(at) {
    if(!Number.isSafeInteger(at)) throw Error('Invalid owner clock');
    const links=new Map(), evidence=[];
    let expires=Infinity;
    for(const [id,history] of byOrder) {
      const binding=history.find(r=>r.from<=at && at<r.to);
      if(!binding) throw new OwnershipConflict('Missing effective owner');
      links.set(id,binding.customer);
      evidence.push([id,binding]);
      expires=Math.min(expires,binding.to);
    }
    return {links,expires,revision:digest(evidence.sort(([a],[b])=>a.localeCompare(b,'en')))};
  };
}
module.exports={registry,OwnershipConflict};
