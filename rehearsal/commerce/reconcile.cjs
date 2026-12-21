'use strict';
// Supplemental diagnostic. Only fixed pilot paths and disposable SQLite files.
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {registry,OwnershipConflict}=require('../../lab/ownership.cjs');
const {assessOrders,checkReview}=require('../../lab/order-ownership.cjs');
const {buildPagedQueues}=require('../../lab/work-queues.cjs');
const {ReviewQueue}=require('../../lab/queue.cjs');
const {ConditionalDesk}=require('../../lab/destination.cjs');
const sha=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
const hash=x=>sha(JSON.stringify(x));
function read(file,pin) {
  const bytes=fs.readFileSync(path.join(__dirname,file));
  assert.equal(sha(bytes),pin,file);
  return JSON.parse(bytes);
}
const pilot='commerce/250/routine/17';
const ledger=read('../ledger.json','2d0a9229e7f94e9fbfc2285819893e2d64352f0c2b5fed8603a7516a9dba0dbb');
assert.equal(ledger.caseId,pilot);
function load(dir,pin) {
  const pins=read(dir+'/hashes.json',pin), f={pins};
  for(const k of ['orders','accounts','lines','manifest','details','bindings'])
    f[k]=read(dir+'/'+k+'.json',pins[k]);
  assert.equal(f.details.caseId,pilot);
  const {at,hours,resource}=f.details;
  return {...f,at,hours,resource};
}
const first=load('../input-v1','09957ced4592773be243016d89a615efbc22fd4eeb3bf5649ca0113ac2b8494b');
const later=load('../input-later-v1','0754ee8da2bc42ea57670bc107b61dfb8313b199dd359b8a36d7c549ac05c67c');
assert.deepEqual(first.pins,ledger.inputSha256);
const effective=first.details.ownerChange.effective;
const stale={...first,bindings:later.bindings,at:effective};
for(const name of ['orders','accounts'])
  assert(effective<later.details.sourceClock[name] && later.details.sourceClock[name]<=later.at);
const owner='commerce-case-analyst';
function index(rows,key,n) {
  const m=new Map(rows.map(r=>[r[key],r]));
  assert.equal(rows.length,n);assert.equal(m.size,n);
  return m;
}
// docs/OPERATOR-TRIALS.md lines 34 and 151. Four percent must exceed $12.
const policy=(ticket,cents)=>ticket?'OPEN_TICKET':4n*BigInt(cents)>120000n?'REVIEW':'INSUFFICIENT_BENEFIT';
assert.deepEqual([policy(false,30000),policy(false,30001),policy(true,30001)],
  ['INSUFFICIENT_BENEFIT','REVIEW','OPEN_TICKET']);
function prepare(f,reference,incident) {
  assert.equal(f.bindings.length,incident==='PilotCurrent'?250:251);
  assert.equal(f.manifest.tenant,'demo');
  for(const [listed,actual] of [[f.manifest.commitments,f.orders.map(o=>o.id)],
                                 [f.manifest.accounts,f.accounts.map(a=>a.customer)]])
    assert.deepEqual([...listed].sort(),actual.sort());
  const links=registry(f.bindings)(f.at).links;
  const accounts=index(f.accounts,'customer',25), lines=index(f.lines,'id',250);
  index(f.orders,'id',250);
  // Translate only copies at the work queue boundary.
  const orders=f.lines.map(o=>{assert.equal(o.tenant,'demo');return {...o,tenant:'demo-rkv'};});
  const queue=buildPagedQueues([{scope:'demo',tenant:'demo-rkv',commerce:{orders}}]).queues.commerce;
  assert.equal(queue.role,owner);
  const items=index(queue.items,'orderId',250);
  const rows=f.orders.map(o=>{
    assert(o.state==='open' && o.resource===f.resource && o.planned<=o.due && o.due<o.planned+f.hours);
    const list=lines.get(o.id).lines;
    assert.equal(list.length,1);
    const [l]=list, units=l.qty-l.coveredQty+l.reversedQty;
    assert([o.amount,l.qty,l.coveredQty,l.reversedQty].every(n=>Number.isSafeInteger(n)&&n>=0));
    // These pilot exports represent fully covered lines followed by reversals.
    assert(l.qty>0 && l.coveredQty===l.qty && l.reversedQty<=l.coveredQty);
    assert.deepEqual(items.get(o.id),{orderId:o.id,lineId:l.lineId,...(units?
      {decision:'ACTION',reason:'REVERSED_UNCOVERED',uncoveredQty:units}:{decision:'CLEAR',reason:'COVERED'})});
    return [o.id,o.customer,links.get(o.id),accounts.get(o.customer).ticket,o.amount,l.qty,l.coveredQty,units];
  });
  assert.deepEqual(rows,reference.rows);
  const expected=reference.customerAggregates.map(([customer,n,cents,qty,covered,reversed,ticket,handling])=>{
    const members=rows.filter(r=>r[2]===customer);
    assert.equal(members.length,n);
    assert.equal(members.reduce((sum,r)=>sum+r[4],0),cents);
    assert.deepEqual([5,6,7].map(i=>members.reduce((sum,r)=>sum+r[i],0)),[qty,covered,reversed]);
    assert.equal(handling,ticket?'HOLD_OPEN_TICKET':'REVIEW_OR_BREAK_EVEN_UNRESOLVED');
    assert(members.every(r=>r[3]===ticket));
    return {customer,exposureCents:cents,orderIds:members.map(r=>r[0]).sort(),decision:policy(ticket,cents)};
  });
  const groups=index(expected,'customer',25);
  const a=assessOrders(f);
  assert.deepEqual([a.status,a.affected,a.exposedCents,a.reviews.length,a.holds.length],['READY',250,7535375,21,4]);
  const actual=index([...a.reviews,...a.holds],'customer',25);
  for(const {decision,...g} of expected) {
    assert.deepEqual(actual.get(g.customer),decision==='REVIEW'?g:{...g,reason:decision});
    if(decision==='REVIEW') assert.deepEqual(checkReview(f,a,g.customer),g);
    else assert.throws(()=>checkReview(f,a,g.customer),/No eligible/);
  }
  const pin={captured_at:new Date(f.at).toISOString(),clock:f.details.sourceClock,pins:f.pins,revision:a.revision};
  const version=hash({pin,owner,incident});
  const view={context:{tenant:'demo',incident,owner,version:'review-v2',pin},version,
    fingerprint:hash([version,queue.items]),forecast:{cases:a.reviews.map(g=>({...g,eligible:true,
      cutoff:a.validUntil,lines:g.orderIds.map(id=>items.get(id))}))}};
  return {f,rows,groups,items,lines,a,view,incident,version};
}
const current=prepare(first,ledger.currentSource,'PilotCurrent');
const refreshed=prepare(later,ledger.laterSource,'PilotRefresh');
const blocked={f:stale,version:null};
const roles={planner:'propose',supervisor:'approve',dispatcher:'dispatch',checker:'verify'};
function session(dir,stage,{file='queue',lookup,exit=false,beforeCreate}={}) {
  const desk=new ConditionalDesk(path.join(dir,'desk.db'),()=>stage.version);
  const q=new ReviewQueue(path.join(dir,file+'.db'),{
    read:()=>{if(!stage.view)throw new OwnershipConflict('OWNER_MISMATCH');return stage.view;},
    clock:()=>stage.f.at,isCurrent:v=>stage.version===v,
    allow:(actor,role,tenant)=>tenant==='demo' && roles[actor]===role,
    desk:{lookup:key=>lookup?lookup(desk,key):desk.lookup(key),create(key,payload,v){
      fs.appendFileSync(path.join(dir,'attempts'),key+'\n',{flush:true});
      beforeCreate?.();
      const receipt=desk.create(key,payload,v);
      if(exit && desk.count()===21) process.exit(73);
      return receipt;
    }}
  });
  return {q,desk,switchTo:s=>{stage=s;},close(){q.close();desk.close();}};
}
const attempts=dir=>fs.readFileSync(path.join(dir,'attempts'),'utf8').trim().split('\n');
async function rejectStale(s,dir) {
  const {q,desk}=s;
  const [a,b]=await q.proposeBatch('planner',['C117','C118']);
  assert.equal(q.review('supervisor',b.key,b.proposal.token,true),'QUEUED');
  const links=registry(stale.bindings)(stale.at).links;
  assert.deepEqual(first.orders.filter(o=>links.get(o.id)!==o.customer).map(o=>o.id),['S0R0']);
  assert.equal(assessOrders(stale).reason,'OWNER_MISMATCH');
  s.switchTo(blocked);
  assert.throws(()=>q.review('supervisor',a.key,a.proposal.token,true),/superseded/);
  await assert.rejects(q.propose('planner','C117'),/OWNER_MISMATCH/);
  await assert.rejects(q.dispatch('dispatcher',b.key),/OWNER_MISMATCH/);
  assert.deepEqual(q.snapshot().actions.map(x=>[x.state,x.receipt]),[['BLOCKED',null],['BLOCKED',null]]);
  assert.equal(desk.count(),0);assert(!fs.existsSync(path.join(dir,'attempts')));
  assert.throws(()=>checkReview(later,current.a,'C117'),/Stale/);
  return a.proposal.token;
}
function approvals(dir) {
  const db=new DatabaseSync(path.join(dir,'queue.db'),{readOnly:true});
  try {
    return db.prepare('SELECT a.key,proposal,proposer,manager,actor,token,approved FROM actions a JOIN reviews r ON a.key=r.key ORDER BY a.rowid')
      .all().map(r=>({...r,proposal:JSON.parse(r.proposal)}));
  } finally {db.close();}
}
async function worker(dir,stage) {
  const s=session(dir,stage,{exit:true});
  const keys=approvals(dir).filter(r=>r.proposal.evidence.snapshotVersion===stage.version).map(r=>r.key);
  assert.equal(keys.length,21);
  await s.q.dispatchBatch('dispatcher',keys);
  throw Error('worker missed interruption');
}
// Fork only closed source queues. The original receiver stays authoritative.
async function faults(dir,stage,keys) {
  const [one,two]=keys;
  const file='faults';
  fs.copyFileSync(path.join(dir,'queue.db'),path.join(dir,file+'.db'));
  function lookup(desk,key) {
    const r=desk.lookup(key);
    if(key===two) return {...r,id:desk.lookup(one).id};
    if(key===keys[2]) return null;
    if(key===keys[3]) return {...r,payload:{...r.payload,exposureCents:r.payload.exposureCents+1}};
    if(key===keys[4]) return {...r,key:one};
    return r;
  }
  const affected=keys.slice(0,5);
  const s=session(dir,stage,{file,lookup});
  try {
    assert.deepEqual(affected.map(k=>s.q.reconcile('checker',k)),
      ['VERIFIED','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN']);
  } finally {s.close();}
  const reopened=session(dir,stage,{file,lookup});
  try {
    const {q,desk}=reopened;
    await q.dispatchBatch('dispatcher',affected);
    const snap=q.snapshot(),byKey=new Map(snap.actions.map(r=>[r.key,r]));
    const states=affected.map(k=>byKey.get(k).state);
    assert.deepEqual(states,['DISPUTED','DISPUTED','UNKNOWN','UNKNOWN','UNKNOWN']);
    assert.equal(snap.disputes.length,1);
    const {holder,claimant,receipt}=snap.disputes[0];
    assert.deepEqual([holder,claimant,receipt],[one,two,desk.lookup(one).id]);
    for(const k of affected.slice(1)) assert.equal(byKey.get(k).receipt,null);
    assert.equal(snap.outcomes.length,0);
    assert.deepEqual(attempts(dir),keys);assert.equal(desk.count(),21);
    const claims=[holder,claimant].map(key=>{
      const original=desk.lookup(key);
      const approved=approvals(dir).find(p=>p.key===key);
      assert.deepEqual(original.payload,approved.proposal.payload);
      assert.equal(original.snapshotVersion,stage.version);
      return {key,originalReceipt:original.id,payloadSha256:hash(original.payload)};
    });
    const conflict={holder,claimant,receipt,claims};
    return affected.map((key,i)=>({key,...(i<2?{conflict}:{}),fault:['holder','duplicate','missing','wrong cents','wrong key'][i],state:states[i]}));
  } finally {reopened.close();}
}
function verify(dir,stage,keys) {
  const {q,desk,close}=session(dir,stage);
  try {
    const snap=q.snapshot();
    assert.deepEqual([snap.disputes.length,snap.outcomes.length,desk.count()],[0,0,21]);
    const old=snap.actions.filter(x=>x.state==='BLOCKED');
    assert.deepEqual(old.map(x=>[x.customer,x.receipt]),stage===refreshed?[['C117',null],['C118',null]]:[]);
    const actions=index(snap.actions.filter(x=>x.state!=='BLOCKED'),'customer',21);
    const approved=index(approvals(dir).filter(x=>keys.includes(x.key)),'key',21);
    const evidence=new Map();
    for(const g of stage.groups.values()) {
      if(g.decision!=='REVIEW') {
        assert(!actions.has(g.customer));
        evidence.set(g.customer,{state:g.decision,key:null,approval:null,receipt:null});
        continue;
      }
      const {key,receipt,state}=actions.get(g.customer);
      assert.equal(key,['demo',stage.incident,'internal_review',g.customer].join('/'));
      assert.equal(state,'VERIFIED');
      const r=approved.get(key);
      assert.deepEqual([r.proposer,r.manager,r.actor,r.approved,r.token,r.proposal.evidence.snapshotVersion],
        ['planner','supervisor','supervisor',1,r.proposal.token,stage.version]);
      const ticket=desk.lookup(key);
      assert.deepEqual(ticket,{key,id:receipt,snapshotVersion:stage.version,payload:{tenant:'demo',incident:stage.incident,owner,
        kind:'internal_review',customer:g.customer,orderIds:g.orderIds,exposureCents:g.exposureCents}});
      assert.deepEqual(r.proposal.payload,ticket.payload);
      assert.deepEqual(r.proposal.evidence.case.lines,g.orderIds.map(id=>stage.items.get(id)));
      evidence.set(g.customer,{state,key,approval:r.token,receipt});
    }
    assert.deepEqual(attempts(dir),keys);
    assert.equal(new Set([...actions.values()].map(x=>x.receipt)).size,21);
    const trace=stage.rows.map(([id,customer,effectiveOwner,ticket,cents,qty,coveredQty,units])=>{
      const item=stage.items.get(id),line=stage.lines.get(id).lines[0];
      assert.equal(customer,effectiveOwner);
      assert.equal(stage.groups.get(customer).orderIds.filter(x=>x===id).length,1);
      return {id,customer,effectiveOwner,ticket,cents,line,units,queue:item,...evidence.get(customer)};
    });
    index(trace,'id',250);
    const exceptions=trace.filter(x=>x.units), verified=exceptions.filter(x=>x.state==='VERIFIED');
    assert.deepEqual([exceptions.length,verified.length,new Set(verified.map(x=>x.receipt)).size,
      exceptions.filter(x=>x.state==='OPEN_TICKET'&&!x.receipt).length],[49,40,18,9]);
    return trace;
  } finally {close();}
}
async function run(stage) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pilot-')));
  try {
    let s=session(dir,current),oldToken,keys;
    if(stage===refreshed) {
      try {oldToken=await rejectStale(s,dir);} finally {s.close();}
      s=session(dir,stage);
    }
    try {
      for(const h of stage.a.holds) await assert.rejects(s.q.propose('planner',h.customer),/No eligible/);
      const proposals=await s.q.proposeBatch('planner',stage.a.reviews.map(g=>g.customer));
      keys=proposals.map(p=>p.key);
      if(oldToken) {
        const replacement=proposals.find(p=>p.proposal.payload.customer==='C117');
        assert.throws(()=>s.q.review('supervisor',replacement.key,oldToken,true),/exact proposal/);
      }
      for(const p of proposals) assert.equal(s.q.review('supervisor',p.key,p.proposal.token,true),'QUEUED');
    } finally {s.close();}
    const child=spawnSync(process.execPath,[__filename,'worker',dir,stage.incident],
      {cwd:__dirname,env:{TMPDIR:path.dirname(dir)},encoding:'utf8',timeout:15000});
    assert.equal(child.status,73,child.stderr);
    assert.deepEqual(attempts(dir),keys);
    s=session(dir,stage);
    let committed;
    try {
      assert.equal(s.desk.count(),21);
      const snapshot=s.q.snapshot();
      assert.deepEqual(snapshot.actions.filter(x=>x.state==='DISPATCHING'&&x.receipt===null).map(x=>x.key),keys);
      assert.equal(snapshot.events.filter(e=>e.event==='ACKNOWLEDGED').length,20);
      assert(!snapshot.events.some(e=>e.key===keys.at(-1)&&e.event==='ACKNOWLEDGED'));
      committed=keys.map(k=>s.desk.lookup(k));
      assert(committed.every(Boolean));
    } finally {s.close();}
    const controls=await faults(dir,stage,keys);
    s=session(dir,stage);
    try {
      assert.deepEqual(await s.q.dispatchBatch('dispatcher',keys),keys.map(()=>'DISPATCHING'));
      for(const k of keys) assert.equal(s.q.reconcile('checker',k),'VERIFIED');
      assert.deepEqual(keys.map(k=>s.desk.lookup(k)),committed);
      assert.deepEqual(attempts(dir),keys);
    } finally {s.close();}
    const trace=verify(dir,stage,keys);
    assert.deepEqual(verify(dir,stage,keys),trace);
    return {source:stage.f.pins,clock:stage.f.details.sourceClock,version:stage.version,
      exit:child.status,interrupted:keys.at(-1),attempts:keys,committed,controls,traceHash:hash(trace),trace};
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
async function runPilot() {
  if(process.argv[2]==='worker') {
    const [, , ,name,incident]=process.argv;
    const dir=name;
    assert(/^pilot-[a-zA-Z0-9]{6}$/.test(path.basename(dir)));
    assert.equal(path.dirname(dir),fs.realpathSync(require('node:os').tmpdir()));
    assert.equal(fs.realpathSync(dir),dir);
    return worker(dir,[current,refreshed].find(s=>s.incident===incident));
  }
  const result={pilot,diagnostic:true,credit:0,current:await run(current),
    stale:'Ownership changed for S0R0. Nothing sent. Fresh review required.',later:await run(refreshed)};
  assert.deepEqual(result.current.trace.filter((r,i)=>r.customer!==result.later.trace[i].customer).map(x=>x.id),['S0R0']);
  return result;
}

async function checkReceiverFence(dir) {
  const s=session(dir,current,{beforeCreate:()=>s.switchTo(refreshed)});
  try {
    const [a]=await s.q.proposeBatch('planner',['C117']);
    assert.equal(s.q.review('supervisor',a.key,a.proposal.token,true),'QUEUED');
    assert.equal(await s.q.dispatch('dispatcher',a.key),'UNKNOWN');
    assert.equal(await s.q.dispatch('dispatcher',a.key),'UNKNOWN');
    assert.deepEqual(attempts(dir),[a.key]);
    assert.equal(s.desk.count(),0);
    assert.equal(s.q.snapshot().actions[0].receipt,null);
  } finally {s.close();}
}

module.exports={runPilot,prepare,checkReceiverFence};
if(require.main===module) runPilot().then(result=>{
  if(result) console.log(JSON.stringify(result));
}).catch(error=>{console.error(error);process.exitCode=1;});
