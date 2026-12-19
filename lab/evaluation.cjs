'use strict';
const {modelInput,validateProposal}=require('./agents.cjs');
const {isDeepStrictEqual}=require('node:util');

// Pre-recorded synthetic responses only. The candidate never sees the labels.
function evaluate(fixtures,{enabled=false,budgetMicros=0}={}) {
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  if(!valid(budgetMicros)||typeof enabled!=='boolean') throw Error('Invalid policy');
  const stats={rulesCorrect:0,candidateCorrect:0,unavailable:0,blocked:0,abstained:0,skipped:0,
    costMicros:0,latencyMs:0,total:fixtures.length};
  for(const {view,expected,response,costMicros,latencyMs} of fixtures) {
    if(!valid(costMicros)||!valid(latencyMs)) throw Error('Invalid fixture cost or latency');
    const baseline=modelInput(view).candidates.map(c=>c.customer);
    if(isDeepStrictEqual(baseline,expected)) stats.rulesCorrect++;
    if(!enabled || costMicros>budgetMicros-stats.costMicros) {stats.skipped++;continue;}
    stats.costMicros+=costMicros;
    if(latencyMs>Number.MAX_SAFE_INTEGER-stats.latencyMs) throw Error("Aggregate latency exceeds safe integer range");
    stats.latencyMs+=latencyMs;
    if(response===null) {stats.unavailable++;continue;}
    let accepted;
    try {accepted=validateProposal(view,response);}
    catch {stats.blocked++;continue;}
    if(!accepted.length) stats.abstained++;
    if(isDeepStrictEqual(accepted,expected)) stats.candidateCorrect++;
  }
  return stats;
}
module.exports={evaluate};
