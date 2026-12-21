'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');

const moduleRoot=path.resolve(__dirname,'..');
const {ReviewQueue}=require(path.join(moduleRoot,'lab/queue.cjs'));
const {SandboxDesk,ConditionalDesk}=require(path.join(moduleRoot,'lab/destination.cjs'));
const {assessOrders}=require(path.join(moduleRoot,'lab/order-ownership.cjs'));

const PILOT='commerce/250/routine/17';
const AT=1797782400000;
const input={
  orders:[{tenant:'demo',id:'S0R0',customer:'C117',resource:'R1',planned:12,due:13,state:'open',amount:30001}],
  accounts:[{tenant:'demo',customer:'C117',ticket:false}],
  manifest:{tenant:'demo',commitments:['S0R0'],accounts:['C117']},
  bindings:[{tenant:'demo',id:'S0R0',customer:'C117',from:AT-60000,to:AT+600000,revision:'owner-v1'}],
  at:AT,resource:'R1',hours:24
};
const inputBefore=JSON.stringify(input);
const assessment=assessOrders(input);
assert.equal(assessment.status,'READY');
assert.deepEqual(assessment.reviews,[{customer:'C117',orderIds:['S0R0'],exposureCents:30001}]);
const version=assessment.revision;
const view={context:{tenant:'demo',incident:PILOT,owner:'commerce-case-analyst',version:'review-v2',
    pin:{captured_at:new Date(AT).toISOString()}},version,fingerprint:version,
  forecast:{cases:assessment.reviews.map(c=>({...c,eligible:true,cutoff:assessment.validUntil}))}};
const roles={planner:['propose'],manager:['approve'],dispatcher:['dispatch'],verifier:['verify'],operator:['outcome']};
const actionKey=['demo',PILOT,'internal_review','C117'].join('/');
const proofFor=receipt=>({tenant:'demo',customer:'C117',receipt,orderIds:['S0R0'],result:'completed',
  reference:'LOCAL-OUTCOME-S0R0',occurredAt:new Date(AT).toISOString()});

function openEnv(dir,meter,{receiverType='conditional',omitStable=false,onOutcomePermission=null}={}){
  const queueFile=path.join(dir,'queue.sqlite');
  const receiverFile=path.join(dir,'receiver.sqlite');
  const receiver=receiverType==='sandbox'?new SandboxDesk(receiverFile):new ConditionalDesk(receiverFile,()=>version);
  const desk={
    create:(...args)=>{meter.creates++;return receiver.create(...args);},
    lookup:key=>{meter.lookups++;return receiver.lookup(key);}
  };
  if(!omitStable && typeof receiver.withStableReceipt==='function')
    desk.withStableReceipt=callback=>receiver.withStableReceipt(callback);
  const allow=(actor,role,tenant)=>{
    if(role==='outcome'){
      meter.outcomePermissionChecks++;
      if(onOutcomePermission)onOutcomePermission(meter.outcomePermissionChecks,receiverFile,actionKey);
    }
    return tenant==='demo'&&roles[actor]?.includes(role)===true;
  };
  const queue=new ReviewQueue(queueFile,{desk,read:async()=>view,allow,clock:()=>AT,isCurrent:v=>v===version});
  return {queue,receiver,desk,queueFile,receiverFile,close(){queue.close();receiver.close();}};
}
function dbRow(file,sql,args=[]){
  const db=new DatabaseSync(file);
  try{return db.prepare(sql).get(...args)||null;}finally{db.close();}
}
function actionRow(file){return dbRow(file,'SELECT key,proposal,state,proposer,manager,receipt FROM actions WHERE key=?',[actionKey]);}
function receiverRow(file){return dbRow(file,'SELECT id,action_key,body,snapshot_version FROM sandbox_tickets WHERE action_key=?',[actionKey]);}
function count(file,table){
  if(table==='receiver')return dbRow(file,'SELECT count(*) AS n FROM sandbox_tickets').n;
  if(table==='hold')return dbRow(file,'SELECT count(*) AS n FROM integrity_holds WHERE key=?',[actionKey]).n;
  if(table==='outcome')return dbRow(file,'SELECT count(*) AS n FROM outcomes WHERE key=?',[actionKey]).n;
  if(table==='holdEvent')return dbRow(file,"SELECT count(*) AS n FROM events WHERE key=? AND event='INTEGRITY_HOLD'",[actionKey]).n;
  throw Error('Unsupported count');
}
function oldOutcome(queue,receipt){
  try{return {accepted:true,value:queue.recordOutcome('operator',actionKey,proofFor(receipt))};}
  catch(e){return {accepted:false,error:e.message};}
}
async function createVerified(dir,meter,options={}){
  fs.mkdirSync(dir,{recursive:true});
  const env=openEnv(dir,meter,options);
  const proposal=await env.queue.propose('planner','C117');
  assert.equal(proposal.key,actionKey);
  assert.equal(env.queue.review('manager',actionKey,proposal.proposal.token,true),'QUEUED');
  assert.equal(await env.queue.dispatch('dispatcher',actionKey),'DISPATCHING');
  assert.equal(env.queue.reconcile('verifier',actionKey),'VERIFIED');
  assert.equal(meter.creates,1);
  const ar=actionRow(env.queueFile),rr=receiverRow(env.receiverFile);
  assert.equal(ar.state,'VERIFIED');assert.equal(ar.receipt,'SD-1');
  assert.equal(rr.id,1);assert.equal(rr.action_key,actionKey);assert.equal(rr.snapshot_version,version);
  assert.deepEqual(JSON.parse(rr.body),proposal.proposal.payload);
  return {...env,originalAction:ar,originalReceiver:rr};
}
function assertActionUnchanged(file,original){assert.deepEqual(actionRow(file),original);}
function directDelete(file){
  const db=new DatabaseSync(file,{timeout:0});
  try{return db.prepare('DELETE FROM sandbox_tickets WHERE action_key=?').run(actionKey).changes;}
  finally{db.close();}
}
function outcomeShape(outcome){return {key:outcome.key,actor:outcome.actor,tenant:outcome.tenant,customer:outcome.customer,
  receipt:outcome.receipt,orderIds:outcome.orderIds,result:outcome.result,reference:outcome.reference,occurredAt:outcome.occurredAt};}

async function simultaneousChangeTrial(dir){
  const meter={creates:0,lookups:0,outcomePermissionChecks:0,competingDelete:null};
  const injection=(n,receiverFile,key)=>{
    if(n!==2||meter.competingDelete)return;
    const competing=new DatabaseSync(receiverFile,{timeout:0});
    try{
      competing.exec('PRAGMA busy_timeout=0');
      const changes=competing.prepare('DELETE FROM sandbox_tickets WHERE action_key=?').run(key).changes;
      meter.competingDelete={blocked:false,changes};
    }catch(e){meter.competingDelete={blocked:true,code:e.code||null,message:e.message};}
    finally{competing.close();}
  };
  let env=await createVerified(dir,meter,{onOutcomePermission:injection});
  const created=env.originalReceiver;
  const originalAction=env.originalAction;
  const result=env.queue.recordOutcome('operator',actionKey,proofFor(env.originalAction.receipt));
  const receiverAfter=receiverRow(env.receiverFile);
  const snap=env.queue.snapshot();
  assert.equal(meter.outcomePermissionChecks,2);
  assert.equal(meter.competingDelete?.blocked,true);
  assert.match(meter.competingDelete.message,/locked|busy/i);
  assert.equal(receiverAfter.id,created.id);assert.equal(receiverAfter.action_key,created.action_key);
  assert.equal(receiverAfter.body,created.body);assert.equal(receiverAfter.snapshot_version,created.snapshot_version);
  assert.equal(env.receiver.count(),1);
  assert.equal(meter.creates,1);
  assert.equal(count(env.queueFile,'outcome'),1);
  assert.deepEqual(outcomeShape(result),{key:actionKey,actor:'operator',...proofFor('SD-'+created.id)});
  assert.equal(snap.outcomes.length,1);assert.equal(snap.disputedOutcomes.length,0);
  const exactBeforeRestart=snap.outcomes[0];
  env.close();

  env=openEnv(dir,meter);
  const afterRestart=env.queue.snapshot();
  assert.equal(afterRestart.outcomes.length,1);
  assert.deepEqual(afterRestart.outcomes[0],exactBeforeRestart);
  const idempotent=env.queue.recordOutcome('operator',actionKey,proofFor('SD-'+created.id));
  assert.deepEqual(outcomeShape(idempotent),outcomeShape(result));
  assert.equal(count(env.queueFile,'outcome'),1);
  assert.equal(env.receiver.count(),1);assert.equal(meter.creates,1);
  const final=env.queue.snapshot();
  assert.equal(final.outcomes.length,1);assert.deepEqual(final.outcomes[0],exactBeforeRestart);
  assertActionUnchanged(env.queueFile,originalAction);
  env.close();
  return {case:'simultaneous-receiver-change-at-outcome-commit',actionKey,receipt:'SD-'+created.id,receiverRowId:created.id,
    competingDeleteAttemptedAtOutcomePermissionCheck:2,competingDelete:meter.competingDelete,
    receiverRowUnchanged:true,outcomeCommitted:true,exactOutcomeAfterRestart:true,
    idempotentRepeatDidNotDuplicate:true,outcomeRows:1,receiverRows:1,createCalls:meter.creates,resendCreates:0};
}
async function lossAndQuarantineTrial(dir){
  const meter={creates:0,lookups:0,outcomePermissionChecks:0,competingDelete:null};
  let env=await createVerified(dir,meter);
  const {queueFile,receiverFile,originalAction,originalReceiver}=env;
  const first=env.queue.recordOutcome('operator',actionKey,proofFor(originalAction.receipt));
  assert.deepEqual(outcomeShape(first),{key:actionKey,actor:'operator',...proofFor(originalAction.receipt)});
  assert.equal(count(queueFile,'outcome'),1);
  env.close();

  assert.equal(directDelete(receiverFile),1);
  assert.equal(dbRow(receiverFile,'SELECT count(*) AS n FROM sandbox_tickets').n,0);
  env=openEnv(dir,meter);
  const lossState=env.queue.reconcile('verifier',actionKey);
  assert.equal(lossState,'INTEGRITY_HOLD');
  let s=env.queue.snapshot();
  assert.equal(s.actions[0].state,'INTEGRITY_HOLD');assert.equal(s.actions[0].readbackState,'VERIFIED');
  assert.equal(s.outcomes.length,0);assert.equal(s.disputedOutcomes.length,1);
  assert.deepEqual(s.disputedOutcomes[0],first);
  assert.equal(count(queueFile,'hold'),1);assert.equal(count(queueFile,'holdEvent'),1);
  const refusedAbsent=oldOutcome(env.queue,originalAction.receipt);
  assert.deepEqual(refusedAbsent,{accepted:false,error:'Receiver integrity hold'});
  assert.equal(count(queueFile,'outcome'),1);
  assertActionUnchanged(queueFile,originalAction);
  env.close();

  env=openEnv(dir,meter);
  s=env.queue.snapshot();
  assert.equal(s.actions[0].state,'INTEGRITY_HOLD');assert.equal(s.outcomes.length,0);
  assert.equal(s.disputedOutcomes.length,1);assert.deepEqual(s.disputedOutcomes[0],first);
  const refusedReopen=oldOutcome(env.queue,originalAction.receipt);
  assert.deepEqual(refusedReopen,{accepted:false,error:'Receiver integrity hold'});
  assert.equal(count(queueFile,'outcome'),1);assert.equal(count(queueFile,'hold'),1);
  assertActionUnchanged(queueFile,originalAction);
  env.close();

  const db=new DatabaseSync(receiverFile);
  try{db.prepare('INSERT INTO sandbox_tickets(id,action_key,body,snapshot_version) VALUES(?,?,?,?)')
    .run(originalReceiver.id,originalReceiver.action_key,originalReceiver.body,originalReceiver.snapshot_version);}
  finally{db.close();}
  assert.deepEqual(receiverRow(receiverFile),originalReceiver);
  env=openEnv(dir,meter);
  assert.equal(env.queue.snapshot().actions[0].state,'INTEGRITY_HOLD');
  const refusedBeforeExactReadback=oldOutcome(env.queue,originalAction.receipt);
  assert.deepEqual(refusedBeforeExactReadback,{accepted:false,error:'Receiver integrity hold'});
  assert.equal(env.queue.reconcile('verifier',actionKey),'VERIFIED');
  s=env.queue.snapshot();
  assert.equal(s.actions[0].state,'VERIFIED');assert.equal(s.actions[0].receipt,originalAction.receipt);
  assert.equal(s.outcomes.length,1);assert.deepEqual(s.outcomes[0],first);assert.equal(s.disputedOutcomes.length,0);
  assert.equal(count(queueFile,'hold'),0);assert.equal(count(queueFile,'outcome'),1);
  assertActionUnchanged(queueFile,originalAction);
  assert.equal(env.receiver.count(),1);assert.equal(meter.creates,1);
  env.close();

  env=openEnv(dir,meter);
  const afterRestoreRestart=env.queue.snapshot();
  assert.equal(afterRestoreRestart.outcomes.length,1);assert.deepEqual(afterRestoreRestart.outcomes[0],first);
  assert.equal(afterRestoreRestart.disputedOutcomes.length,0);assert.equal(count(queueFile,'hold'),0);
  const repeat=env.queue.recordOutcome('operator',actionKey,proofFor(originalAction.receipt));
  assert.deepEqual(outcomeShape(repeat),outcomeShape(first));
  assert.equal(count(queueFile,'outcome'),1);assert.equal(meter.creates,1);
  env.close();
  return {case:'loss-reopen-exact-restore-prior-outcome-quarantine',actionKey,receipt:originalAction.receipt,
    loss:'INTEGRITY_HOLD',holdDurableAcrossRestart:true,earlierOutcomeQuarantined:true,
    outcomeRefusedWhileMissing:true,outcomeRefusedAfterRestoreBeforeReadback:true,
    exactReadback:'VERIFIED',priorOutcomeRestoredAfterExactReadback:true,
    exactOutcomeAfterRestart:true,outcomeRows:1,receiverRows:1,createCalls:meter.creates,resendCreates:0,
    originalActionRowUnchanged:true};
}
async function legacySchemaTrial(dir){
  const meter={creates:0,lookups:0,outcomePermissionChecks:0,competingDelete:null};
  let env=await createVerified(dir,meter);
  const {queueFile,receiverFile,originalAction,originalReceiver}=env;
  env.close();
  fs.rmSync(receiverFile,{force:true});
  fs.rmSync(receiverFile+'-wal',{force:true});fs.rmSync(receiverFile+'-shm',{force:true});
  let db=new DatabaseSync(receiverFile);
  try{
    db.exec(`CREATE TABLE sandbox_tickets(
      id INTEGER PRIMARY KEY, action_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(
        json_valid(body) AND json_extract(body,'$.tenant') IS 'demo' AND
        json_extract(body,'$.kind') IS 'internal_review'
      )
    ) STRICT`);
    db.prepare('INSERT INTO sandbox_tickets(id,action_key,body) VALUES(?,?,?)')
      .run(originalReceiver.id,originalReceiver.action_key,originalReceiver.body);
  }finally{db.close();}
  const beforeColumns=dbRow(receiverFile,'PRAGMA table_info(sandbox_tickets)');
  assert(beforeColumns); // first column exists; explicit column list below proves revision absent
  const preDb=new DatabaseSync(receiverFile);
  let preNames;
  try{preNames=preDb.prepare('PRAGMA table_info(sandbox_tickets)').all().map(c=>c.name);}finally{preDb.close();}
  assert.deepEqual(preNames,['id','action_key','body']);

  env=openEnv(dir,meter,{receiverType:'sandbox'});
  const migratedNames=new DatabaseSync(receiverFile);
  let postNames;
  try{postNames=migratedNames.prepare('PRAGMA table_info(sandbox_tickets)').all().map(c=>c.name);}finally{migratedNames.close();}
  assert.deepEqual(postNames,['id','action_key','body','snapshot_version']);
  const legacyTicket=receiverRow(receiverFile);
  assert.equal(legacyTicket.id,originalReceiver.id);assert.equal(legacyTicket.action_key,originalReceiver.action_key);
  assert.equal(legacyTicket.body,originalReceiver.body);assert.equal(legacyTicket.snapshot_version,null);
  const lostVersionReadback=env.queue.reconcile('verifier',actionKey);
  assert.equal(lostVersionReadback,'INTEGRITY_HOLD');
  const refused=oldOutcome(env.queue,originalAction.receipt);
  assert.deepEqual(refused,{accepted:false,error:'Receiver integrity hold'});
  let s=env.queue.snapshot();
  assert.equal(s.actions[0].state,'INTEGRITY_HOLD');assert.equal(s.outcomes.length,0);
  assert.equal(count(queueFile,'hold'),1);assertActionUnchanged(queueFile,originalAction);
  env.close();

  env=openEnv(dir,meter,{receiverType:'sandbox'});
  s=env.queue.snapshot();
  assert.equal(s.actions[0].state,'INTEGRITY_HOLD');assert.equal(s.actions[0].readbackState,'VERIFIED');
  assert.deepEqual(receiverRow(receiverFile),legacyTicket);
  assert.equal(count(queueFile,'hold'),1);assert.equal(meter.creates,1);assert.equal(env.receiver.count(),1);
  assertActionUnchanged(queueFile,originalAction);
  env.close();
  return {case:'old-schema-no-revision-column',actionKey,receipt:originalAction.receipt,
    preMigrationColumns:preNames,postMigrationColumns:postNames,legacyRevisionAfterMigration:null,
    legacyRowIdentityAndPayloadPreserved:true,readback:'INTEGRITY_HOLD',
    noFalseApproval:true,outcomeError:refused.error,holdDurableAfterRestart:true,outcomeRows:0,
    receiverRows:1,createCalls:meter.creates,resendCreates:0,originalActionRowUnchanged:true};
}
async function missingStabilityWrapperTrial(dir){
  const meter={creates:0,lookups:0,outcomePermissionChecks:0,competingDelete:null};
  let env=await createVerified(dir,meter,{omitStable:true});
  const {queueFile,receiverFile,originalAction}=env;
  assert.equal(typeof env.desk.withStableReceipt,'undefined');
  assert.equal(typeof env.receiver.withStableReceipt,'function');
  // The queue sees only the deliberately limited wrapper, not the underlying method.
  const missingMethod=oldOutcome(env.queue,originalAction.receipt);
  assert.deepEqual(missingMethod,{accepted:false,error:'Stable receiver readback required. Manual review required.'});
  assert.equal(count(queueFile,'outcome'),0);assert.equal(env.queue.snapshot().actions[0].state,'VERIFIED');
  assert.equal(meter.creates,1);assert.equal(env.receiver.count(),1);
  assert.equal(meter.outcomePermissionChecks,1);
  env.close();

  env=openEnv(dir,meter,{omitStable:true});
  const again=oldOutcome(env.queue,originalAction.receipt);
  assert.deepEqual(again,missingMethod);assert.equal(count(queueFile,'outcome'),0);
  assert.equal(env.queue.snapshot().actions[0].state,'VERIFIED');
  assert.equal(meter.creates,1);assert.equal(env.receiver.count(),1);
  env.close();
  return {case:'wrapper-missing-withStableReceipt',actionKey,receipt:originalAction.receipt,
    behavior:'fail-closed unsupported adapter interface',error:missingMethod.error,
    outcomeRows:0,stateAfterRestart:'VERIFIED',receiverRows:1,createCalls:meter.creates,resendCreates:0};
}
function receiptTest(name, scenario) {
  test(name, async t => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'commerce-receipt-'));
    t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
    await scenario(dir);
    assert.equal(JSON.stringify(input), inputBefore);
  });
}

for (const post of [false, true]) {
  receiptTest(post ? 'verified receipt loss persists a hold until exact restoration'
                   : 'unverified receipt loss stays unknown without resending', async sub => {
    const meter={creates:0,lookups:0,outcomePermissionChecks:0};
    let e=openEnv(sub,meter);
    const a=await e.queue.propose('planner','C117');
    e.queue.review('manager',actionKey,a.proposal.token,true);
    await e.queue.dispatch('dispatcher',actionKey);
    const row=receiverRow(e.receiverFile);
    if(post)assert.equal(e.queue.reconcile('verifier',actionKey),'VERIFIED');
    e.close(); assert.equal(directDelete(e.receiverFile),1);
    e=openEnv(sub,meter);
    assert.throws(()=>e.queue.reconcile('operator',actionKey),/Permission denied/);
    const state=e.queue.reconcile('verifier',actionKey);
    assert.equal(state,post?'INTEGRITY_HOLD':'UNKNOWN');
    assert.equal(actionRow(e.queueFile).receipt,post?'SD-1':null);
    assert.equal(oldOutcome(e.queue,'SD-1').accepted,false);
    e.close(); e=openEnv(sub,meter);assert.equal(count(e.queueFile,'hold'),Number(post));
    await e.queue.dispatch('dispatcher',actionKey);assert.equal(meter.creates,1);
    const db=new DatabaseSync(e.receiverFile);
    db.prepare('INSERT INTO sandbox_tickets(id,action_key,body,snapshot_version) VALUES(?,?,?,?)').run(row.id,row.action_key,row.body,'incorrect');
    assert.equal(e.queue.reconcile('verifier',actionKey),state);
    db.prepare('UPDATE sandbox_tickets SET snapshot_version=?').run(row.snapshot_version);db.close();
    assert.equal(oldOutcome(e.queue,'SD-1').accepted,false);
    assert.equal(count(e.queueFile,'outcome'),0);
    assert.equal(e.queue.reconcile('verifier',actionKey),'VERIFIED');
    assert.equal(count(e.queueFile,'hold'),0);assert.equal(meter.creates,1);
    e.close();
  });
}

receiptTest('receiver cannot change during an outcome decision', simultaneousChangeTrial);
receiptTest('receipt loss quarantines existing outcome evidence', lossAndQuarantineTrial);
receiptTest('legacy receipts never acquire an inferred snapshot revision', legacySchemaTrial);
receiptTest('outcomes require a stable receiver readback', missingStabilityWrapperTrial);
