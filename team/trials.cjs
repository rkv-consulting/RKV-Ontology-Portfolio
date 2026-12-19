'use strict';
const domains=['commerce','field-service','property','manufacturing'];
const profiles=[[1,250],[5,10000],[50,100000]];
const scenarios=['routine','shortage','owner-change','partial-conflict','crash-after-send'];
const trials=[];
for(const domain of domains) for(const [sites,records] of profiles)
  for(const scenario of scenarios) for(const seed of [17,41,73,101])
    trials.push(Object.freeze({id:[domain,records,scenario,seed].join('/'),domain,sites,records,scenario,seed}));
Object.freeze(trials);

function coverage(evidence,revision) {
  if(!/^[0-9a-f]{40}$/.test(revision)) throw Error('Full revision required');
  const byId=new Map(trials.map(item=>[item.id,item]));
  const results=new Map();
  for(const row of evidence) {
    if(row.revision!==revision || row.status==='BLOCKED') continue;
    if(!byId.has(row.id)||!['PASS','FAIL'].includes(row.status)||
       ![row.input,row.expected,row.observed].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||
       !Number.isSafeInteger(row.safetyFailures)||row.safetyFailures<0||
       (row.status==='PASS'&&(row.safetyFailures||row.expected!==row.observed)))
      throw Error('Invalid trial evidence');
    if(results.has(row.id)) throw Error('Supply one adjudicated result per case');
    results.set(row.id,row);
  }
  const groups={};
  let passed=0,safetyFailures=0;
  for(const {id,domain,records} of trials) {
    const group=groups[domain+'/'+records]??={completed:0,passed:0};
    const result=results.get(id);
    if(!result) continue;
    group.completed++;
    safetyFailures+=result.safetyFailures;
    if(result.status==='PASS'){group.passed++;passed++;}
  }
  return {total:trials.length,completed:results.size,passed,failed:results.size-passed,safetyFailures,groups,
    reached90:results.size>=216,reached95:Object.values(groups).every(g=>g.completed>=19)};
}
if(require.main===module) console.log(JSON.stringify(trials,null,2));
module.exports={trials,coverage};
