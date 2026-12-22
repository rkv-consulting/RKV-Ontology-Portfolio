'use strict';
globalThis.fetch=()=>{throw Error('offline')};
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {trials,coverage}=require('./team/trials.cjs'),{buildPagedQueues}=require('./lab/work-queues.cjs'),{ReviewQueue}=require('./lab/queue.cjs'),{ConditionalDesk}=require('./lab/destination.cjs');
const {publish,confirm,reportLink}=require('./lab/business-ledger.cjs');
// An exported directory can run smoke checks but cannot claim a Git revision.
function candidateRevision() {
 if(!fs.existsSync(path.join(__dirname,'.git')))return null;
 const git=(...args)=>spawnSync('git',args,{cwd:__dirname,encoding:'utf8'});
 const extra=git('ls-files','--others','-z');
 const readback=['compare','confirm'].includes(process.argv[2]);
 if(extra.status!==0)return null;
 for(const name of extra.stdout.split('\0')){
  if(!name || /^allcases-(?:one|two)[01]\.jsonl$/.test(name))continue;
  if(readback && name==='allcases-summary.json')continue;
  if(reportLink(__dirname,name)){
   console.error('Retained report hard link:',name);
   continue;
  }
  return null;
 }
 const head=git('rev-parse','--verify','HEAD');
 if(head.status!==0 || git('diff','--quiet','HEAD','--').status!==0)return null;
 assert.match(head.stdout.trim(),/^[0-9a-f]{40}$/);
 return head.stdout.trim();
}
const revision=candidateRevision();

const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fingerprintFiles=['rehearsal/test-row-audit.py','lab/business-ledger.cjs','lab/row-evidence.cjs','lab/ownership.cjs','rehearsal/audit-rows.py','team/trials.cjs','lab/queue.cjs','lab/destination.cjs','lab/work-queues.cjs','lab/exception-shift.cjs','expected-shift.cjs','reference.cjs','handoff.cjs','lab/shift-capacity.cjs','lab/order-ownership.cjs','lab/lot-reservations.cjs','lab/urgent-review.cjs','lab/property-handoff.cjs'];
const tree=revision?spawnSync('git',['rev-parse','HEAD^{tree}'],{cwd:__dirname,encoding:'utf8'}).stdout.trim():null;
if(revision)assert.match(tree,/^[a-f0-9]{40}$/);
const generator=hash([tree,fs.readFileSync(__filename,'utf8'),...fingerprintFiles.map(p=>fs.readFileSync(path.join(__dirname,p),'utf8'))]);
const tenant='demo-rkv', shiftClock=Date.parse('2026-01-05T09:00:00Z');
const names={'commerce':['commerce','commerce-case-analyst'],'field-service':['fieldService','field-dispatcher'],'property':['property','property-coordinator'],'manufacturing':['manufacturing','quality-planner']};
const label=['CLEAR','COVERED',0];
function simulate(t,negative=false,dir,inputOnly=false){
 const n=t.records,S=t.sites, seed=t.seed, conflict=t.scenario==='partial-conflict',short=t.scenario==='shortage';
 const [section,role]=names[t.domain],pages=[],expected=[],load=Array(S).fill(0),first=new Set();
 assert.equal(n%S,0);
 const per=n/S,cap=short?Math.floor(per/3):per, slots=[],lots=[],inventory=[];
 for(let s=0;s<S;s++){const sku='S'+s;slots.push({tenant,id:sku,capacity:cap});lots.push({tenant,id:'L'+s,quality:'pass',sku,onHand:cap});inventory.push({tenant,sku,onHand:cap})}
 let x=seed;
 for(let i=0;i<n;i++){
  x=(Math.imul(x,1664525)+1013904223)>>>0;
  const s=(i+seed)%S,sku='S'+s,id=sku+'R'+i,ambiguous=conflict&&(i===n-1||i%127===seed%127),k=i%500;
  if(!k){const page={scope:'demo',tenant};page[section]=section==='commerce'?{orders:[]}:section==='manufacturing'?{reservations:[],lots:i?[]:lots,inventory:i?[]:inventory}:section==='fieldService'?{slots:i?[]:slots,requests:[]}:{requests:[]};pages.push(page)}
  const q=pages.at(-1)[section];
  let e;
  if(section==='commerce'){
   const qty=3+(x%12),gap=short?(1+(x%3)):0,rev=ambiguous?qty+1:x%5===0?1:0;
   q.orders.push({tenant,id,lines:[{lineId:'A',qty,coveredQty:qty-gap,reversedQty:rev}]});
   e=ambiguous?['REVIEW','REVERSAL_EXCEEDS_COVERAGE',0]:rev?['ACTION','REVERSED_UNCOVERED',gap+1]:gap?['ACTION','UNCOVERED',gap]:label;
  }else if(section==='fieldService'){
   const declined=x%19===0,eligible=x%11!==0;
   q.requests.push({tenant,id,slotId:ambiguous?'Z':sku,eligible,declined});
   e=declined?['CLOSED','DECLINED',0]:!eligible?['CLOSED','INELIGIBLE',0]:ambiguous?['REVIEW','UNKNOWN_SLOT',0]:load[s]>=cap?['WAITLIST','SLOT_FULL',0]:['BOOKED','CAPACITY_AVAILABLE',0];
   if(e[0]==='BOOKED')load[s]++;
  }else if(section==='property'){
   const urgent=x%(short?4:43)===0;
   q.requests.push({tenant,id,unit:sku+'U'+i,category:'heating',urgent,observedAt:shiftClock,dueAt:shiftClock+(ambiguous?-1:60000)});
   e=ambiguous?['URGENT','CHECK_DEADLINE',0]:urgent?['URGENT','REPORTED_URGENT',0]:['ROUTINE','REPORTED_ROUTINE',0];
  }else{
   q.reservations.push({tenant,id,sku,lotId:ambiguous?'Z':'L'+s,qty:1});
   if(ambiguous)e=['REVIEW','UNKNOWN_LOT',0];
   else if(load[s]<cap){e=['RESERVED','ALLOCATED',0];load[s]++}
   else if(!first.has(s)){first.add(s);e=['SHORT','INSUFFICIENT_INVENTORY',1]}
   else e=['HOLD','EARLIER_SHORTAGE',0];
  }
  expected.push([id,...e,section==='property'?'NOT_INFERRED':null])
 }
 const input=hash([t,pages]);
 if(inputOnly)return input;
 const independent=require('./reference.cjs')(t,pages),digest=hash(independent);
 assert.equal(hash(expected),digest,'generator vs blind ledger');
 const result=buildPagedQueues(pages).queues[section];
 assert.equal(result.role,role);assert.equal(result.items.length,n);
 const actual=result.items.map(r=>[r.id??r.orderId,r.decision,r.reason,r.shortQty??r.uncoveredQty??0,r.access??null]);
 if(negative)actual[0][1]='WRONG';
 const observed=hash(actual);
 if(digest!==observed){let i=actual.findIndex((v,i)=>JSON.stringify(v)!==JSON.stringify(expected[i]));throw Error('Mismatch '+JSON.stringify([i,expected[i],actual[i]]))}
 if(section==='fieldService'||section==='manufacturing'){
  const totals=result.slots||result.inventory;assert.equal(totals.length,S);
  totals.forEach((r,s)=>{assert.equal(r.booked??r.reserved,load[s]);assert.equal(r.remaining,cap-load[s])})
 }
 const focus=actual.findIndex(r=>['URGENT','ACTION','SHORT','REVIEW','WAITLIST'].includes(r[1]));
 const ledger=require('./lab/exception-shift.cjs'); const expectedExceptions=require('./expected-shift.cjs')(t,independent);const shiftExpected=hash(expectedExceptions);assert.equal(ledger.prepare(dir,t,actual),expectedExceptions.length);return {business:require("./lab/business-ledger.cjs").plan(t,pages,section,actual),actual,shiftExpected,input,expected:digest,observed,role,counts:result.counts,focus:actual[focus<0?0:focus][0],pages:pages.length};
}
function open(dir,meta,mode){
 const {t,focus,role,observed}=meta;
 const incident='Sim'+trials.findIndex(a=>a.id===t.id),customer='C'+t.seed;
 const key='demo/'+incident+'/internal_review/'+customer;
 let owner=role,version='V1',now=shiftClock;
 const desk=new ConditionalDesk(path.join(dir,'desk.sqlite'),()=>version);
 const view=()=>({context:{tenant:'demo',incident,owner,version:'review-v2',pin:{captured_at:new Date(shiftClock).toISOString()}},
   version,fingerprint:observed,forecast:{cases:[{eligible:true,customer,orderIds:[focus],exposureCents:0,cutoff:shiftClock+600000}]}});
 const roles={planner:'propose',supervisor:'approve',dispatcher:'dispatch',checker:'verify',closer:'outcome'};
 const options={read:view,clock:()=>now,allow:(a,r,ten)=>ten==='demo'&&roles[a]===r,isCurrent:v=>version===v,
 desk:{lookup:k=>desk.lookup(k),withStableReceipt:decide=>desk.withStableReceipt(decide),create:(k,p,v)=>{
  fs.appendFileSync(path.join(dir,'attempts'),k+'\n');
  const ack=desk.create(k,p,v);if(mode==='interrupt')process.exit(73);return ack
 }}};
 const db=path.join(dir,'source.sqlite'),copy=path.join(dir,'preclaim.sqlite');
 let queue=new ReviewQueue(db,options);
 async function stage(){
  const p=await queue.propose('planner',customer);assert.equal(p.key,key);
  assert.equal(queue.review('supervisor',key,p.proposal.token,true),'QUEUED');
  queue.close();fs.copyFileSync(db,copy,fs.constants.COPYFILE_EXCL);queue=new ReviewQueue(db,options);
  if(t.scenario==='owner-change'){owner='successor';now+=1000}
  return queue.dispatch('dispatcher',key);
 }
 function close(){queue.close();desk.close()}
 async function check(){
  const changed=t.scenario==='owner-change',crash=t.scenario==='crash-after-send';
  if(!crash)assert.equal(await stage(),changed?'BLOCKED':'DISPATCHING');
  const keyFile=path.join(dir,'attempts');
  if(changed){assert.equal(desk.count(),0);assert.equal(fs.existsSync(keyFile),false);assert.equal(queue.snapshot().actions[0].state,'BLOCKED');return {state:'BLOCKED_STALE',attempts:0}}
  assert.equal(queue.snapshot().actions[0].state,'DISPATCHING');
  assert.equal(queue.handoff('checker')[0].resend,false);
  assert.equal(await queue.dispatch('dispatcher',key),'DISPATCHING');
  assert.equal(queue.reconcile('checker',key),'VERIFIED');
  const ticket=desk.lookup(key);assert.equal(ticket.id,'SD-1');
  assert.deepEqual(ticket.payload,{tenant:'demo',incident,kind:'internal_review',owner:role,customer,orderIds:[focus],exposureCents:0});
  now+=2000;
  queue.recordOutcome('closer',key,{tenant:'demo',customer,receipt:ticket.id,orderIds:[focus],result:'completed',reference:incident+'Final',occurredAt:new Date(now).toISOString()});
  assert.equal(queue.snapshot().outcomes.length,1);
  const recovered=new ReviewQueue(copy,{...options,restoreActor:'checker'});
  try{
   assert.equal(recovered.handoff('checker')[0].state,'UNKNOWN');
   assert.equal(recovered.reconcile('checker',key),'VERIFIED');
   assert.equal(recovered.snapshot().actions[0].receipt,ticket.id);
   assert.equal(recovered.snapshot().outcomes.length,0);
  }finally{recovered.close()}
  assert.equal(fs.readFileSync(keyFile,'utf8'),key+'\n');assert.equal(desk.count(),1);
  return {state:'VERIFIED',attempts:1,interrupted:crash,restored:true,receipt:ticket.id}
 }
 return {stage,close,check}
}
async function runCase(dir,meta){
 if(meta.t.scenario==='crash-after-send'){
  fs.writeFileSync(path.join(dir,'case.json'),JSON.stringify(meta),{flag:'wx'});
  const child=spawnSync(process.execPath,[__filename,'interrupt',dir],{env:{},encoding:'utf8',timeout:15000});
  if(child.status!==73)throw Error('Expected controlled exit. '+child.status+' '+child.stderr?.slice(0,240));
 }
 const job=open(dir,meta,'readback');
 try{return await job.check()}finally{job.close()}
}
async function runTrial(t){
  assert(trials.includes(t),'unregistered case');
  const start=performance.now(),dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-shift-'));
  const row={...t,revision,tree,generator,status:'BLOCKED',diagnostic:'FAIL',type:'independent-development-rehearsal'};
  try{
   const {actual,business,...check}=simulate(t,false,dir);
   const readBusiness=require("./lab/business-ledger.cjs").save(dir,business);
   Object.assign(row,check);
   const sites=new Map();
   for(const [id,decision] of actual){
    const site=id.split('R')[0];
    if(!sites.has(site)||id===check.focus)sites.set(site,id);
   }
   assert.equal(sites.size,t.sites);
   row.siteChecks=[];
   for(const [site,focus] of sites){
    const folder=path.join(dir,site);
    fs.mkdirSync(folder);
    const outcome=require('./handoff.cjs')(folder,{t,focus});
    row.siteChecks.push([site,focus,outcome]);
    if(focus===check.focus)row.handoff=outcome;
   }
   assert.ok(row.handoff);

   const {processShift}=require('./lab/exception-shift.cjs');
   if(t.scenario!=='crash-after-send')processShift(dir,t,true);
   row.review=await runCase(dir,{t,focus:check.focus,role:check.role,observed:hash([check.observed,check.focus,row.handoff])});
   row.shift=processShift(dir,t,false,readback=>{
    row.rowEvidence=require('./lab/row-evidence.cjs').pack(t,actual,readback);
   });
   assert.equal(row.shift.observed,row.shiftExpected);
   assert.equal(row.shift.receipts+row.shift.holds+row.shift.stale,row.shift.exceptions);
   row.business=readBusiness();
   row.diagnostic='PASS';
  }catch(e){row.error=String(e).slice(0,500);console.log('Failed',t.id,row.error)}
  finally{fs.rmSync(dir,{force:true,recursive:true})}
  row.elapsedMs=Math.round(performance.now()-start);row.peakRssKiB=process.resourceUsage().maxRSS;
  return row;
}
async function main(){
 if(process.argv[2]==='preview'){
  const row=await runTrial(trials.find(t=>t.id===process.argv[3]));
  assert.equal(row.diagnostic,'PASS');
  process.stdout.write(JSON.stringify(row));
  return;
 }
 const [mode,part]=process.argv.slice(2);
 if(mode==='interrupt'){
  const meta=JSON.parse(fs.readFileSync(path.join(part,'case.json'),'utf8'));
  assert.equal(meta.t.scenario,'crash-after-send');
  require('./lab/exception-shift.cjs').processShift(part,meta.t,true);
  const job=open(part,meta,'interrupt');await job.stage();throw Error('No interruption')
 }
 assert.equal(new Set(trials.map(t=>t.id)).size,240);
 if(mode==='inputs'){
  console.log(JSON.stringify(Object.fromEntries(trials.map(t=>[t.id,simulate(t,false,null,true)]))));
  return;
 }
 if(mode!=='smoke')assert.ok(revision,'Full runs require a clean Git checkout');
 if(mode==='confirm'){
  assert.match(part,/^allcases-(?:(?:one|two)[01]\.jsonl|summary\.json)$/);
  confirm(path.join(__dirname,part),process.argv[4]);
  console.log('Confirmed durable bytes only. Run compare to validate the reports.');
  return;
 }
 if(mode==='compare'){
  const collect=run=>[0,1].flatMap(p=>fs.readFileSync(path.join(__dirname,'allcases-'+run+p+'.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)));
  const a=collect('one'),b=collect('two');
  for(const rows of [a,b]){
   assert.equal(rows.length,240);
   assert.deepEqual(new Set(rows.map(t=>t.id)),new Set(trials.map(t=>t.id)));
   for(const row of rows){
    assert.equal(row.revision,revision,'mixed Git revisions');
    assert.equal(row.status,'BLOCKED','rehearsals cannot award acceptance');
    assert.equal(row.generator,generator,'mixed simulation code');
    assert.equal(row.expected,row.observed,'queue mismatch');
    assert.equal(row.shiftExpected,row.shift?.observed,'exception ledger mismatch');
   }
  }
  const results=a.filter((r,i)=>r.diagnostic==='PASS'&&b[i].diagnostic==='PASS'&&r.id===b[i].id&&r.generator===generator&&b[i].generator===generator&&JSON.stringify(r.shift)===JSON.stringify(b[i].shift)&&JSON.stringify(r.rowEvidence)===JSON.stringify(b[i].rowEvidence)&&JSON.stringify(r.siteChecks)===JSON.stringify(b[i].siteChecks)&&r.business?.sha256===b[i].business?.sha256&&r.handoff===b[i].handoff&&r.input===b[i].input&&r.observed===b[i].observed&&JSON.stringify(r.review)===JSON.stringify(b[i].review));
  const summary={revision,generator,totals:Object.fromEntries(['exceptions','receipts','holds','stale'].map(k=>[k,results.reduce((s,r)=>s+r.shift[k],0)])),registered:a.length,repeatMatched:results.length,recordsPerRun:results.reduce((n,r)=>n+r.records,0),crashReadbacks:results.filter(r=>r.review.interrupted).length,staleHeld:results.filter(r=>r.review.state==='BLOCKED_STALE').length,recoveredBackups:results.filter(r=>r.review.restored).length,siteChecks:results.reduce((n,r)=>n+r.siteChecks.length,0),formalCoverage:coverage(a,revision).completed,formalBlock:'supplemental business proposals checked for all rows; separate domain fixture sampled once per site; human sign-off and full acceptance pending'};
  assert.equal(summary.repeatMatched,240);
  assert.equal(summary.formalCoverage,0);
  assert.equal(summary.recordsPerRun,8820000);
  assert.deepEqual([summary.crashReadbacks,summary.staleHeld,summary.recoveredBackups],[48,48,192]);
  assert.equal(summary.siteChecks,4480);
  const audit=spawnSync('python3',['rehearsal/audit-rows.py'],{cwd:__dirname,encoding:'utf8',timeout:600000});
  assert.equal(audit.status,0,audit.stderr||String(audit.error));
  console.error(audit.stdout.trim());
  const controls=spawnSync('python3',['rehearsal/test-row-audit.py'],{cwd:__dirname,encoding:'utf8',timeout:900000});
  assert.equal(controls.status,0,controls.stderr||String(controls.error));
  const proof=JSON.parse(controls.stdout);
  assert.equal(proof.revision,revision);
  assert.equal(proof.tree,tree);
  assert.equal(proof.generator,generator);
  assert.equal(proof.cases,240);
  // 31 fixed controls per case, plus stream permutations and receipt mutations.
  const required = results.reduce((n,r)=>n+31+Number(r.business.dictionary.length>1)
    +Number(r.rowEvidence.dictionary.length>1)+(r.shift.exceptions?3:0),0);
  assert.equal(proof.rejected,required,'incomplete negative controls');
  summary.controls=proof;
  publish(path.join(__dirname,'allcases-summary.json'),JSON.stringify(summary,null,2));
  console.log(JSON.stringify(summary));
  return;
 }
 assert(['one','two','smoke'].includes(mode));assert(['0','1'].includes(part));
 const out=path.join(__dirname,'allcases-'+mode+part+'.jsonl');
 assert(!fs.existsSync(out),'output shard already exists');
 const lines=[];
 for(const domain of Object.keys(names))assert.throws(()=>simulate(trials.find(t=>t.domain===domain),true),/Mismatch/);
 let done=0,fail=0;
 for(const [index,t] of trials.entries()){
  if(mode==='smoke'?t.records!==250||t.seed!==17:Math.floor(index/20)%2!==Number(part))continue;
  const row=await runTrial(t);
  if(row.diagnostic!=='PASS')fail++;
  lines.push(JSON.stringify(row)+'\n');done++;
  if(done%20===0)console.log(mode,part,t.domain,t.records,done,'processed',fail,'failed');
 }
 publish(out,lines.join(''));
 if(fail)process.exitCode=1
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
