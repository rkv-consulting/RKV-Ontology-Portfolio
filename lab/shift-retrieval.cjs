'use strict';
const {evidence}=require('./shift.cjs');

// Synthetic, offline retrieval over scoped shift evidence. Every call asks
// shift.evidence afresh (no cache), so revocation, scope and role checks run
// before any ranking and foreign or hidden rows never reach the scorer.
const MAX_QUERY=200;
const MAX_LIMIT=20;
const tokens=value=>String(value).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function checkArgs(query,limit) {
  if(typeof query!=='string'||query.length>MAX_QUERY) throw new TypeError('query must be a string of at most '+MAX_QUERY+' characters');
  const terms=[...new Set(tokens(query))];
  if(!terms.length) throw new RangeError('query must contain a searchable word');
  if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_LIMIT) throw new RangeError('limit must be an integer from 1 to '+MAX_LIMIT);
  return terms;
}

function retrieve(input,principal,query,limit=5) {
  const terms=checkArgs(query,limit);
  const data=evidence(input,principal);
  const ranked=[];
  data.groups.forEach(({name,items},groupIndex)=>items.forEach((item,itemIndex)=>{
    const words=new Set();
    for(const value of Object.values(item)) if(typeof value==='string') for(const word of tokens(value)) words.add(word);
    const score=terms.reduce((sum,term)=>sum+(words.has(term)?1:0),0);
    if(score) ranked.push({score,groupIndex,itemIndex,name,item});
  }));
  ranked.sort((a,b)=>b.score-a.score||a.groupIndex-b.groupIndex||a.itemIndex-b.itemIndex);
  return ranked.slice(0,limit).map(({name,item})=>({name,item:{...item}}));
}

module.exports={retrieve,tokens,MAX_QUERY,MAX_LIMIT};
