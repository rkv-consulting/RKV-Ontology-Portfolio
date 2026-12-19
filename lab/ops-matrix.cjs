'use strict';
// Ordered, synthetic forecasts only. No actions or network.
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const sizes=[250,10000,100000,1000000];
const batchSize=5000;

// [decision,reason,input]. Labels are fixed before any adapter is loaded.
// The first case represents the common incident in a surge.
const visit=(priority,minutesToDue,etaMinutes,accessConfirmed,openCase)=>
  ({priority,minutesToDue,etaMinutes,accessConfirmed,openCase});
const lot=(required,available,qualityHold,openCase)=>({required,available,qualityHold,openCase});
const truth={
  maintenance:[
    ['REVIEW','LATE',visit('routine',30,31,true,false)],
    ['ESCALATE','EMERGENCY',visit('emergency',0,90,false,true)],
    ['HOLD','OPEN_CASE',visit('routine',1,2,false,true)],
    ['HOLD','ACCESS',visit('routine',3,20,false,false)],
    ['CLEAR','ON_TIME',visit('routine',15,15,true,false)],
    ['CLEAR','ON_TIME',visit('routine',0,0,true,false)]
  ],
  manufacturing:[
    ['REVIEW','SHORTAGE',lot(50,49,false,false)],
    ['HOLD','QUALITY',lot(50,51,true,true)],
    ['HOLD','QUALITY',lot(1,0,true,false)],
    ['CLEAR','SUFFICIENT',lot(75,75,false,true)],
    ['HOLD','OPEN_CASE',lot(75,0,false,true)],
    ['CLEAR','SUFFICIENT',lot(25,26,false,false)]
  ]
};

// Each 100 consecutive records contains 75 incidents plus 5 of each boundary case.
// A coprime stride rotates the order. No group or timing model is assumed.
function label(table,i) {
  const slot=(i*37)%100;
  return table[slot<75 ? 0 : 1+(slot-75)%5];
}
function sample(domain,n,assess) {
  if(!Object.hasOwn(truth,domain)||!sizes.includes(n)) throw Error('Unknown trial');
  const table=truth[domain];
  assess ??= require('../adapters/'+domain+'.cjs').assess;
  const reasons={};
  let assessMs=0;
  const t0=performance.now();
  for(let start=0;start<n;start+=batchSize) {
    const count=Math.min(batchSize,n-start);
    const input=Array.from({length:count},(_,j)=>({
      tenant:'demo',id:'K'+(start+j),...label(table,start+j)[2]
    }));
    const before=performance.now();
    const result=assess(input);
    assessMs+=performance.now()-before;
    if(!Array.isArray(result)||result.length!==count) throw Error('Wrong output count');
    for(let j=0;j<count;j++) {
      const i=start+j;
      const [decision,reason]=label(table,i);
      const row=result[j];
      if(!row||row.id!=='K'+i||row.decision!==decision||row.reason!==reason||
        Reflect.ownKeys(row).length!==3||!['id','decision','reason'].every(k=>Object.hasOwn(row,k)))
        throw Error(domain+' mismatch at K'+i);
      reasons[reason]=(reasons[reason]??0)+1;
    }
  }
  return {domain,verifiedRows:n,batches:Math.ceil(n/batchSize),reasons,
    assessMs:+assessMs.toFixed(2),totalMs:+(performance.now()-t0).toFixed(2),
    peakRSSMiB:+(process.resourceUsage().maxRSS/1024).toFixed(2)};
}
function matrix(million=false) {
  const cases=[];
  for(const domain of Object.keys(truth)) for(const size of sizes.slice(0,million?4:3)) {
    const output=execFileSync(process.execPath,['--max-old-space-size=256',__filename,
      '--sample',domain,String(size)],{timeout:60000,encoding:'utf8',maxBuffer:65536});
    cases.push(JSON.parse(output));
  }
  return {node:process.version,batchSize,cases,
    limits:'Single-process synthetic batches per sample. No cross-batch duplicate check, storage, API or action. assessMs excludes generation and verification. totalMs includes both. Peak RSS includes Node.'};
}
if(require.main===module) {
  const [flag,domain,n]=process.argv.slice(2);
  if(flag && !['--sample','--million'].includes(flag)) throw Error('Expected --million or no flag');
  console.log(JSON.stringify(flag==='--sample'?sample(domain,Number(n)):matrix(flag==='--million')));
}
module.exports={sample,matrix};
