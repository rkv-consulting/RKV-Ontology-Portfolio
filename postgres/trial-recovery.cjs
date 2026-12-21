'use strict';
// Disposable synthetic cluster only. Never accept or inherit a database endpoint.
const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {createServer} = require('node:net');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {exportPair,versionFor} = require('./export.cjs');

assert.ok(process.getuid?.() > 0, 'Use a non-root POSIX account with PostgreSQL 16 or 17 on PATH');
process.umask(0o077);
const root = require('node:fs').realpathSync(mkdtempSync(join(tmpdir(),'rkv-trial-')));
const base = {PATH:process.env.PATH, HOME:root, LC_ALL:'C', TZ:'UTC'};
const credentials = {};
const pass = name => credentials[name] ??= randomBytes(24).toString('hex');
const checks = [], clients = new Set();
const args = ['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const admin = 'postgres';
let data, endpoint;
function run(bin, argv, env=base, input) {
  const out = spawnSync(bin,argv,{env,cwd:root,input,encoding:'utf8',timeout:30000});
  if(out.error) throw out.error;
  // Never echo the command's input or a failing password assignment.
  assert.equal(out.status,0,bin+' '+out.stderr.replace(/[0-9a-f]{48}/g,'[redacted]'));
  return out.stdout.trim();
}
function db(user=admin, name='trial') {
  return {...base,...endpoint,PGUSER:user,PGPASSWORD:pass(user),PGAPPNAME:name,
    PGCONNECT_TIMEOUT:'4',PGOPTIONS:'-c statement_timeout=15000 -c idle_in_transaction_session_timeout=30000'};
}
const sql = (q,user) => run('psql',args,db(user),q);
const control = (...options) => run('pg_ctl',['-D',data,'-w','-t','20',...options]);
async function boot() {
  const probe = createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  endpoint = {PGHOST:'127.0.0.1', PGPORT:String(port),PGDATABASE:'rkv_test'};
  control('-l',data+'.log','-o','-h 127.0.0.1 -p '+port+' -c unix_socket_directories= -c jit=off','start');
}
async function init(name) {
  data = join(root,name);
  const pw = data+'.pw';
  writeFileSync(pw,pass(admin)+'\n');
  run('initdb',['--no-locale','-E','UTF8','--auth=scram-sha-256','--pwfile='+pw,'-U',admin,'-D',data]);
  rmSync(pw);
  await boot();
  run('createdb',['-w','rkv_test'],{...db(),PGDATABASE:'postgres'});
  assert.equal(sql('SHOW data_directory;'),require('node:fs').realpathSync(data));
  assert.equal(sql('SHOW fsync; SHOW synchronous_commit; SHOW transaction_isolation;'),'on\non\nread committed');
}
// Start one actual login. While open, the caller can hold an uncommitted transaction.
function client(name,user,q,hold=false) {
  const child=spawn('psql',args,{env:db(user,name),cwd:root,timeout:25000});
  clients.add(child);
  let stdout='',stderr='';
  child.stdout.on('data',d=>{stdout+=d;});
  child.stderr.on('data',d=>{stderr+=d;});
  child.stdin.on('error',()=>{}); // Expected when the database is deliberately interrupted.
  const result = new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>{clients.delete(child);resolve({code,stdout:stdout.trim(),stderr});});
  });
  child.stdin.write(q+'\n');
  if(!hold) child.stdin.end();
  return async (tail='',failure=null)=>{
    if(tail) child.stdin.end(tail+'\n');
    const out = await result;
    if(failure) {
      assert.notEqual(out.code,0,name+' unexpectedly succeeded');
      assert.match(out.stderr,failure);
    } else assert.equal(out.code,0,name+' '+out.stderr);
    return out.stdout;
  };
}
async function waitFor(name,condition="state='idle in transaction'") {
  const deadline=Date.now()+4500;
  while(Date.now()<deadline) {
    if(sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='"+name+"' AND "+condition)==='1')return;
    await delay(25);
  }
  throw Error('Did not observe required transaction state for '+name);
}
const blockedBy = name => "(SELECT pid FROM pg_stat_activity WHERE application_name='"+name+"')=ANY(pg_blocking_pids(pid))";
const users={writer:'ingest',writer2:'ingest',other:'ingest',planner:'plan',planner2:'plan',
  reviewer:'review',sender:'dispatch',sender2:'dispatch',sender3:'dispatch',other_sender:'dispatch',checker:'verify',observer:'outcome'};
const pending = "SELECT action_id FROM rkv.pending_review ORDER BY action_id;";
const claim = id => "SELECT rkv.claim_review('"+id+"');";
const receipt = id => "INSERT INTO rkv.receipt(tenant,action_id,external_id,readback) VALUES('A','"+id+"','desk-"+id+"','{\"test\":true}');";
function approve(id,digest="a") {
  return "INSERT INTO rkv.approval(tenant,action_id,digest,proposer) VALUES('A','"+id+"',repeat('"+digest+"',64),'planner');";
}
// Capture the source inventory separately from the archives in this drill.
const claimInventory='SELECT to_jsonb(c)::text FROM rkv.dispatch_claim c ORDER BY tenant,action_id';

// Simulate an older restore in a separate database. The claim archive and
// local receiver survive independently of the database being restored.
// Parity with tests/conditional-recovery.test.cjs: synthetic $5,000 exposure,
// accepted before the reply was lost. Wrong amount or owner fails closed.
const exposure={tenant:'demo',kind:'internal_review',customer:'C1',incident:'i1',
  owner:'Operations lead',orderIds:['K1'],exposureCents:500000};
const readbacks={'receiver-amount':{exposureCents:500001},'receiver-owner':{owner:'Different owner'}};
function olderRestore(archive,claims,expectedClaims,scenario) {
  let attempts=0;
  class SandboxDesk extends require('../lab/destination.cjs').SandboxDesk {
    create(...args){attempts++;return super.create(...args);}
  }
  const receiver=join(root,scenario+'.sqlite');
  const key='A/i1/C1/desk/internal_review';
  const payload=structuredClone(exposure);
  const desk=new SandboxDesk(receiver);
  try {
    // The only send in each scenario. Recovery must never call create again.
    desk.create(key,{...payload,...readbacks[scenario]});
  } finally {desk.close();}
  const sent=()=>{
    assert.equal(attempts,1,"receiver create attempts");
    const view=new SandboxDesk(receiver);
    try {return {count:view.count(),unresolved:view.lookup('A/i2/C1/desk/internal_review')};}
    finally {view.close();}
  };

  const target='before_claim';
  const restored=(q,user=admin)=>run('psql',args,{...db(user),PGDATABASE:target},q);
  const restore=file=>run('pg_restore',['-w','--single-transaction','-d',target,file],db());
  const start=Date.now();
  sql('CREATE DATABASE before_claim WITH ALLOW_CONNECTIONS false;');
  sql('REVOKE CONNECT ON DATABASE before_claim FROM PUBLIC; ALTER DATABASE before_claim ALLOW_CONNECTIONS true;');
  restore(archive);
  assert.equal(restored("SELECT has_database_privilege('sender2',current_database(),'CONNECT');"),'f');
  const countClaims=()=>Number(restored('SELECT count(*) FROM rkv.dispatch_claim;'));
  const before=countClaims();
  assert.equal(before,0);
  // Negative control under the administrator connection. Never dispatch.
  assert.equal(restored("BEGIN; SET LOCAL SESSION AUTHORIZATION sender2; "+claim('a1')+" ROLLBACK;"),'t');
  restore(claims);
  if(scenario==='changed-claimant')
    restored("UPDATE rkv.dispatch_claim SET claimed_by='sender3' WHERE action_id='a1';");
  const fenced=()=>assert.equal(restored(`SELECT count(*) FROM pg_roles WHERE rolcanlogin
      AND pg_has_role(oid,'rkv_dispatch','USAGE') AND NOT rolsuper
      AND has_database_privilege(oid,current_database(),'CONNECT')`),'0');
  // Read-only operator escalation from restored rows. Existing scoped grants only:
  // a dispatch login reads claims, the verifier reads receipts and disputes, each in a
  // READ ONLY transaction on the administrator connection while dispatch lacks CONNECT.
  // The report carries operation references and statuses, never readbacks, external
  // ids, amounts or owners. It is not delivered anywhere.
  const scoped=(user,q)=>`BEGIN READ ONLY; SET LOCAL SESSION AUTHORIZATION ${user}; ${q} COMMIT;`;
  const claimRows=`SELECT coalesce(json_agg(json_build_object('tenant',tenant,'action',action_id,
    'operation',concat_ws('/',tenant,incident,customer_id,destination,kind)) ORDER BY action_id),'[]')
    FROM rkv.dispatch_claim;`;
  const checkedRows=`SELECT json_build_object(
    'receipts',(SELECT coalesce(json_agg(action_id ORDER BY action_id),'[]') FROM rkv.receipt),
    'disputes',(SELECT coalesce(json_agg(DISTINCT action_id ORDER BY action_id),'[]') FROM rkv.dispute));`;
  function escalation(differences) {
    fenced();
    const claims=JSON.parse(restored(scoped('sender2',claimRows)));
    const checked=JSON.parse(restored(scoped('checker',checkedRows)));
    assert.deepEqual(claims.map(c=>c.tenant),['A','A']);
    // The foreign tenant's dispatch scope sees none of tenant A's claims, receipts or disputes.
    assert.deepEqual({claims:JSON.parse(restored(scoped('other_sender',claimRows))),
      ...JSON.parse(restored(scoped('other_sender',checkedRows)))},{claims:[],receipts:[],disputes:[]});
    // Reading cannot reserve work. A claim attempt inside the report transaction is refused.
    const attempt=spawnSync('psql',args,{env:{...db(),PGDATABASE:target},cwd:root,
      input:scoped('sender2',claim('a2')),encoding:'utf8',timeout:30000});
    assert.notEqual(attempt.status,0,'claim inside read-only report');
    assert.match(attempt.stderr,/25006/);
    const report=claims.filter(c=>!checked.receipts.includes(c.action)||checked.disputes.includes(c.action))
      .map(c=>({operation:c.operation,
        status:checked.disputes.includes(c.action)?'disputed receipt'
          :differences[c.action]?'readback differs: '+differences[c.action].join(', '):'no readback found',
        resend:false,next:'manual review',notification:'not sent'}));
    assert.doesNotMatch(JSON.stringify(report),/SD-|desk-|50000|Operations lead|Different owner|exposure|orderIds/);
    fenced();
    return report;
  }
  const differing=(expected,found)=>Object.keys(expected)
    .filter(k=>!require('node:util').isDeepStrictEqual(expected[k],found?.[k]))
    .map(k=>({exposureCents:'amount',owner:'owner'})[k]??'other');
  function hold(reason,report) {
    fenced();
    assert.equal(restored('SELECT count(*) FROM rkv.receipt;'),'0');
    assert.equal(restored('SELECT count(*) FROM rkv.outcome;'),'0');
    assert.equal(restored('SELECT count(*) FROM rkv.trusted_outcome;'),'0');
    assert.deepEqual(sent(),{count:1,unresolved:null});
    sql('DROP DATABASE before_claim;');
    return report ? {scenario,reason,escalation:report} : {scenario,reason};
  }
  if(restored(claimInventory)!==expectedClaims) return hold('claim mismatch');
  const operation=`SELECT concat_ws('/',tenant,incident,customer_id,destination,kind)
    FROM rkv.dispatch_claim WHERE tenant='A' AND action_id=`;
  const readback=new SandboxDesk(receiver);
  try {
    const accepted=restored(operation+"'a1'");
    const unresolved=restored(operation+"'a2'");
    assert.equal(accepted,key);
    assert.equal(unresolved,'A/i2/C1/desk/internal_review');
    // Resolve the approved intent and its exact version of the commitment.
    const approved=JSON.parse(restored(`SELECT json_build_object(
      'tenant','demo','kind',i.kind,'customer',i.customer_id,'incident',i.incident,
      'owner',i.evidence->>'owner','orderIds',i.evidence->'orders','exposureCents',c.amount_usd_cents)
      FROM rkv.dispatch_claim d JOIN rkv.intent i USING(tenant,action_id)
      JOIN rkv.approval a USING(tenant,action_id,digest,proposer)
      JOIN rkv.commitment c ON c.tenant=i.tenant AND c.version=i.version
        AND c.customer_id=i.customer_id AND c.order_id=(i.evidence->'orders'->>0)
      WHERE d.tenant='A' AND d.action_id='a1' AND jsonb_array_length(i.evidence->'orders')=1;`));
    assert.deepEqual(approved,exposure,'restored approval must match the synthetic scenario');
    const found=readback.lookup(accepted);
    if(!require('node:util').isDeepStrictEqual(found,{id:'SD-1',key,payload:approved})) {
      assert.equal(readback.lookup(unresolved),null);
      return hold('receiver mismatch',escalation({a1:differing(approved,found?.payload)}));
    }
    assert.equal(readback.lookup(unresolved),null);
    assert.equal(readback.count(),1);
    // Synthetic receipt only. The unmatched claim stays reserved for review.
    restored("BEGIN; SET LOCAL SESSION AUTHORIZATION checker; "+
      receipt('a1').replace('desk-a1',found.id).replace('{"test":true}',JSON.stringify(found.payload))+" COMMIT;");
  } finally {readback.close();}
  const recoveredClaims=countClaims()-before;
  assert.equal(recoveredClaims,2);
  const matched=Number(restored('SELECT count(*) FROM rkv.receipt;'));
  assert.equal(matched,1);
  assert.equal(restored('SELECT action_id,external_id FROM rkv.receipt;'),'a1|SD-1');
  assert.equal(restored('SELECT count(*) FROM rkv.trusted_outcome;'),'0');
  // Exact match a1 leaves the report. Unresolved a2 stays for manual review.
  const report=escalation({});
  // In the disposable restore only, collide with the existing receipt before dispatch reconnects.
  restored("BEGIN; SET LOCAL SESSION AUTHORIZATION checker; "+receipt('a2').replace('desk-a2','SD-1')+" COMMIT;");
  const disputed=escalation({});
  assert.deepEqual(disputed,['i1','i2'].map(i=>({operation:'A/'+i+'/C1/desk/internal_review',
    status:'disputed receipt',resend:false,next:'manual review',notification:'not sent'})));
  assert.equal(restored('SELECT count(*) FROM rkv.trusted_outcome;'),'0');
  checks.push('Fenced restore escalates both disputed actions despite retained receipt');
  sql('GRANT CONNECT ON DATABASE before_claim TO sender2;');
  assert.equal(restored(claim('a1')+claim('a2'),'sender2'),'f\nf');
  // Recovered by readback alone. The receiver still holds the single original ticket.
  const after=sent();
  assert.deepEqual(after,{count:1,unresolved:null});
  sql('DROP DATABASE before_claim;');
  return {elapsedMs:Date.now()-start,recoveredClaims,matched,held:recoveredClaims-matched,
    exposureCents:payload.exposureCents,resent:attempts-1,escalation:report};
}

async function trial() {
  const version=run('postgres',['--version']);
  assert.match(version,/PostgreSQL\) (16|17)\./);
  await init('postgres');
  const smoke=run('psql',[...args,'-f',join(__dirname,'001_pilot.sql'),'-f',join(__dirname,'smoke.sql')],db());
  assert.match(smoke,/all pilot checks completed/);
  assert.match(run(process.execPath,[join(__dirname,'bridge-smoke.cjs')],db()),/bridge passed/);
  checks.push('Existing SQL smoke and Node bridge smoke');
  for(const [login,role] of Object.entries(users)) {
    sql("CREATE ROLE "+login+" LOGIN PASSWORD '"+pass(login)+"' IN ROLE rkv_"+role+";"+
        "INSERT INTO rkv.principal(login,tenant,sponsor) VALUES('"+login+"','"+(login.startsWith('other')?'B':'A')+"','trial');");
  }
  const now=Date.now(), captured=new Date(now-60000).toISOString();
  const pair={asOf:now,validUntil:now+600000,pin:{tenant:'A',captured_at:captured,time_origin:captured,
    orders:{snapshot_id:'o1',batch_id:'b1'},support:{snapshot_id:'s1',batch_id:'b2'}},
    rows:[{tenant:'A',id:'K1',customer:'C1',resource:'R1',planned:1,due:2,amount:500000,state:'open',ticket:false}]};
  const publish=exportPair(pair);
  const held=client('gate','writer',"BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('rkv-publish:A',0));",true);
  await waitFor('gate');
  const a=client('loader1','writer',publish), b=client('loader2','writer2',publish);
  await Promise.all(['loader1','loader2'].map(name=>waitFor(name,blockedBy('gate'))));
  assert.equal(sql('SELECT count(*) FROM rkv.active_snapshot;','planner'),'0');
  await held('COMMIT;');
  await Promise.all([a(),b()]);
  const source="SELECT count(*),sum(amount_usd_cents) FROM rkv.commitment JOIN rkv.active_snapshot USING (tenant,version);";
  assert.equal(sql(source,'writer'),'1|500000');
  assert.equal(sql(source,'other'),'0|');
  assert.equal(sql('SELECT count(*) FROM rkv.snapshot;','planner'),'1');
  checks.push('Two blocked publishers replay one version and a separate tenant sees zero commitments');
  const intent = (id,incident,cutoff="now()+interval '5 minutes'",revision=pair,digest="a") =>
    "INSERT INTO rkv.intent(tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff) "+
    "VALUES('A','"+id+"','"+versionFor(revision)+"','C1','"+incident+"','desk','internal_review',repeat('"+digest+"',64),"+
    "'{\"orders\":[\"K1\"],\"owner\":\"Operations lead\"}',"+cutoff+");";
  const leader=client('first','planner','BEGIN; '+intent('a1','i1'),true);
  await waitFor('first');
  const follower=client('second','planner2',intent('duplicate','i1'));
  await waitFor('second',blockedBy('first'));
  await leader('COMMIT;');
  await follower('',/23505/);
  assert.equal(sql('SELECT action_id FROM rkv.intent;','reviewer'),'a1');
  checks.push('Competing planners for one business key serialize and the loser gets SQLSTATE 23505');
  sql(intent('a2','i2')+intent('expired','i3',"now()-interval '5 minutes'"),'planner');
  sql(approve('a1')+approve('a2')+approve('expired'),'reviewer');
  await client('no_claim','checker',receipt('a1'))('',/23503/);
  await client('no_dispatch','planner',claim('a1'))('',/42501/);
  assert.equal(sql(claim('expired')+claim('missing'),'sender2'),'f\nf');
  assert.equal(sql(claim('a1'),'other_sender'),'f');
  checks.push('Unclaimed receipt, wrong role, expired, missing and other-tenant work are denied');
  const left=client('left','sender','BEGIN; '+pending,true);
  const right=client('right','sender2','BEGIN; '+pending,true);
  await Promise.all([waitFor('left'),waitFor('right')]);
  sql("UPDATE rkv.principal SET enabled=false WHERE login='sender';");
  assert.equal(await left("SELECT count(*) FROM rkv.pending_review; COMMIT;"),'a1\na2\n0');
  assert.equal(await right('COMMIT;'),'a1\na2');
  assert.equal(sql(claim('a1'),'sender'),'f');
  for(const actor of ['planner','reviewer']) {
    sql("UPDATE rkv.principal SET enabled=false WHERE login='"+actor+"';");
    assert.equal(sql(pending,'sender2'),'');
    assert.equal(sql(claim('a1'),'sender2'),'f');
    sql("UPDATE rkv.principal SET enabled=true WHERE login='"+actor+"';");
  }
  for (const [revoke,restore] of [
    ['REVOKE rkv_plan FROM planner;', 'GRANT rkv_plan TO planner;'],
    ['REVOKE rkv_review FROM reviewer;', 'GRANT rkv_review TO reviewer;'],
    ['ALTER ROLE reviewer NOLOGIN;', 'ALTER ROLE reviewer LOGIN;']
  ]) {
    sql(revoke);
    assert.equal(sql(pending,'sender2'),'');
    assert.equal(sql(claim('a1'),'sender2'),'f');
    sql(restore);
  }
  checks.push('Two readers see the same work. Revoked bindings, revoked memberships and disabled reviewer login block claims.');
  const archive=join(root,'before-claim.dump');
  run('pg_dump',['-w','-Fc','-f',archive],db());
  const winner=client('claim_winner','sender2','BEGIN; '+claim('a1'),true);
  await waitFor('claim_winner');
  const competitor=client('claim_loser','sender3','BEGIN; '+claim('a1'),true);
  // Accept either a wait on the winner or an immediate rejection by a skip-locked implementation.
  await waitFor('claim_loser',"(state='idle in transaction' OR "+blockedBy('claim_winner')+")");
  assert.equal(await winner('COMMIT;'),'t');
  assert.equal(await competitor('COMMIT;'),'f');
  const dumpClaims=file=>run('pg_dump',['-w','-Fc','-t','rkv.dispatch_claim','--data-only','-f',file],db());
  const partial=join(root,'partial.dump');
  dumpClaims(partial);
  assert.equal(sql("BEGIN; "+claim('a2')+" ROLLBACK;",'sender2'),'t');
  assert.equal(sql(claim('a2'),'sender3'),'t');
  assert.equal(sql(pending,'sender2'),'a1\na2'); // Observation alone does not reserve a send.
  checks.push('Two dispatch transactions overlap. One wins a1. Rolled-back a2 is claimable again.');
  const expectedClaims=sql(claimInventory);
  const complete=join(root,'claims.dump');
  dumpClaims(complete);
  const escalated=(operation,status)=>({operation,status,resend:false,next:'manual review',notification:'not sent'});
  const unresolved=escalated('A/i2/C1/desk/internal_review','no readback found');
  for(const scenario of ['partial','changed-claimant','receiver-amount','receiver-owner']) {
    const held=olderRestore(archive,scenario==='partial'?partial:complete,expectedClaims,scenario);
    const mismatch={'receiver-amount':'amount','receiver-owner':'owner'}[scenario];
    assert.deepEqual(held,mismatch ? {scenario,reason:'receiver mismatch',escalation:[
      escalated('A/i1/C1/desk/internal_review','readback differs: '+mismatch),unresolved]}
      : {scenario,reason:'claim mismatch'});
    checks.push('Dispatch stayed disabled with no receipt, outcome, credit or resend for '+scenario);
  }
  checks.push('Read-only escalation reports amount and owner mismatches and unresolved a2 by operation, no resend, manual review');
  const recovery=olderRestore(archive,complete,expectedClaims,'healthy');
  assert.equal(recovery.recoveredClaims,2);
  assert.equal(recovery.matched,1);
  assert.equal(recovery.held,1);
  assert.equal(recovery.exposureCents,500000);
  assert.equal(recovery.resent,0);
  // Exact match a1 leaves the report. Unresolved a2 remains.
  assert.deepEqual(recovery.escalation,[unresolved]);
  checks.push('Exact match leaves the escalation report. Foreign tenant scope sees no claims, receipts or disputes.');
  checks.push('Pre-claim restore fenced until both reservations recovered and receiver checked');
  checks.push('Synthetic $5,000 exact readback recovered one receipt without resend or outcome credit');
  const staleRead='BEGIN ISOLATION LEVEL REPEATABLE READ; ';
  await client('stale_receipt','checker',staleRead+receipt('a1'))('',/42501/);
  sql(receipt('a1'),'checker');
  assert.equal(sql('SELECT count(*) FROM rkv.outcome;','observer'),'0');
  const observation="INSERT INTO rkv.outcome(tenant,action_id,source_ref,result,observed_at) VALUES('A','a1','source1','completed',now());";
  await client('stale_outcome','observer',staleRead+observation)('',/42501/);
  sql(observation,'observer');
  checks.push('Receipt and outcome writers reject stale transaction snapshots');
  let commerce;
  if (process.argv.includes('--commerce')) {
    assert.match(version,/PostgreSQL\) 17\./);
    const fixture=require('./commerce-recovery.cjs');
    for (const [login,role] of Object.entries(fixture.roles)) {
      sql("CREATE ROLE "+login+" LOGIN PASSWORD '"+pass(login)+"' IN ROLE rkv_"+role+";"+
          "INSERT INTO rkv.principal(login,tenant,sponsor) VALUES('"+login+"','"+fixture.tenant+"','trial');");
      users[login]=role;
    }
    commerce=await fixture.loadCommerce(sql);
  }
  const interrupted=client('inflight','checker','BEGIN; '+receipt('a2'),true);
  await waitFor('inflight');
  assert.equal(sql(pending,'sender2'),'a2');
  control('-m','immediate','stop');
  await interrupted('SELECT 1;',/connection|terminat|server closed/i);
  await boot();
  assert.match(readFileSync(data+'.log','utf8'),/automatic recovery in progress|redo starts at/);
  function verify(disputed=false) {
    assert.equal(sql(source,'writer'),'1|500000');
    assert.equal(sql(source,'other'),'0|');
    assert.equal(sql(pending,'sender'),'');
    assert.equal(sql(pending,'sender2'),disputed?'':'a2');
    assert.equal(sql('SELECT count(*) FROM rkv.trusted_outcome;','observer'),disputed?'0':'1');
    assert.equal(sql('SELECT action_id,external_id FROM rkv.dispute ORDER BY action_id;','checker'),
      disputed?'a1|desk-a1\na2|desk-a1':'');
    assert.equal(sql('SELECT action_id,external_id,verifier FROM rkv.receipt;','checker'),'a1|desk-a1|checker');
    assert.equal(sql('SELECT action_id,result,observed_by FROM rkv.outcome;','observer'),'a1|completed|observer');
    assert.equal(sql('SELECT action_id,claimed_by FROM rkv.dispatch_claim ORDER BY action_id;','sender2'),'a1|sender2\na2|sender3');
    assert.equal(sql('SELECT count(*) FROM rkv.dispatch_claim;','other_sender'),'0');
    assert.equal(sql(claim('a1')+claim('a2'),'sender2'),'f\nf');
    assert.equal(sql('SELECT DISTINCT proposer,reviewer FROM rkv.approval;','reviewer'),'planner|reviewer');
  }
  verify();
  commerce?.inspect('wal');
  checks.push('Immediate server stop and WAL recovery retain the committed receipt only. No completion inferred.');
  // A second claim reports the first receipt. Retain the observation, remove credit.
  const collision=receipt('a2').replace('desk-a2','desk-a1');
  sql(collision+collision,'checker');
  verify(true);
  checks.push('Duplicate receipt reports hold both claims and remove trusted outcome credit');
  run('pg_dumpall',['-w','--roles-only','--no-role-passwords','-f',join(root,'roles.sql')],db());
  run('pg_dump',['-w','-Fc','-f',join(root,'data.dump')],db());
  const backup=join(root,'basebackup');
  const replication=db();
  delete replication.PGOPTIONS;
  run('pg_basebackup',['-w','-c','fast','-X','stream','-D',backup],replication);
  run('pg_verifybackup',[backup]);
  control('-m','fast','stop');
  // Boot the verified physical backup on its own fresh port, with the source stopped.
  data=backup;
  await boot();
  assert.equal(sql('SHOW data_directory;'),require('node:fs').realpathSync(backup));
  verify(true);
  commerce?.inspect('physical');
  checks.push('Physical base backup, manifest verification and independent boot preserve checked invariants');
  control('-m','fast','stop');
  await init('restored');
  // Use the same bootstrap role since it is the grantor of these memberships.
  // It already exists after initdb. Keep the password assigned by initdb.
  const roles=readFileSync(join(root,'roles.sql'),'utf8');
  assert.equal(roles.match(/^CREATE ROLE postgres;$/gm)?.length,1);
  sql(roles.replace(/^CREATE ROLE postgres;$/m,''));
  run('pg_restore',['-w','--single-transaction','-d','rkv_test',join(root,'data.dump')],db());
  for(const login of Object.keys(users)){
    delete credentials[login];
    sql("ALTER ROLE "+login+" PASSWORD '"+pass(login)+"';");
  }
  verify(true);
  commerce?.inspect('logical');
  checks.push('Logical restore in a distinct empty cluster with fresh trial passwords preserves checked invariants');
  // A later distinct receipt must not silently clear the manual dispute.
  sql(receipt('a2'),'checker');
  await client('held_outcome','observer',
    "INSERT INTO rkv.outcome(tenant,action_id,source_ref,result,observed_at) VALUES('A','a2','source2','completed',now());")('',/23514/);
  assert.equal(sql('SELECT count(*) FROM rkv.outcome;','observer'),'1');
  assert.equal(sql('SELECT count(*) FROM rkv.trusted_outcome;','observer'),'0');
  checks.push('Restored disputes prevent new outcomes even after a distinct receipt arrives');
  await client('claim_override','sender2',
    "INSERT INTO rkv.dispatch_claim(tenant,action_id,claimed_by) VALUES('A','expired','sender3');")('',/42501/);
  await client('actor_override','planner2',
    intent('forged','i5').replace('kind,digest', 'kind,proposer,digest').replace("',repeat(", "','planner',repeat("))('',/42501/);
  sql(intent('old','i4')+intent('awaiting','i5'),'planner');
  sql(approve('old'),'reviewer');
  assert.equal(sql(pending,'sender3'),'old');
  const updated=structuredClone(pair);
  updated.pin.captured_at=new Date(now-30000).toISOString();
  updated.pin.orders.snapshot_id='o2';
  updated.pin.support.snapshot_id='s2';
  updated.rows[0].amount=12400;
  const publication=exportPair(updated);
  assert.match(publication,/COMMIT;\s*$/);
  const publishing=client('publishing','writer2',publication.replace(/COMMIT;\s*$/,''),true);
  await waitFor('publishing');
  const overtaken=client('overtaken','sender3',claim('old'));
  await waitFor('overtaken',blockedBy('publishing'));
  await publishing('COMMIT;');
  assert.equal(await overtaken(),'f');
  assert.equal(sql(source,'writer'),'1|12400');
  assert.equal(sql(pending,'sender3'),'');
  assert.equal(sql(claim('old'),'sender3'),'f');
  assert.equal(sql('SELECT count(*) FROM rkv.dispatch_claim;','sender3'),'2');
  checks.push('Restored database accepts a new capture and prevents first dispatch of superseded work');
  const revise=(id,incident,digest='b')=>intent(id,incident,undefined,updated,digest);
  await client('stale','planner',intent('old2','i6'))('',/23514/);
  await client('stale_approval','reviewer',approve('awaiting'))('',/23514/);
  await client('postclaim','planner',revise('repeat','i2'))('',/23514/);
  await client('postreceipt','planner',revise('repeat2','i1'))('',/23514/);
  await client('old_digest','planner',revise('copy','i4','a'))('',/23505/);
  await client('old_id','planner',revise('old','i4'))('',/23505/);
  sql(revise('new','i4'),'planner');
  await client('duplicate_revision','planner',revise('another','i4','c'))('',/23505/);
  assert.equal(sql(claim('new'),'sender2'),'f');
  await client('wrong_digest','reviewer',approve('new'))('',/23503/);
  sql(approve('new','b'),'reviewer');
  assert.equal(sql(pending,'sender2'),'new');
  assert.equal(sql(claim('old')+claim('new')+claim('new'),'sender2'),'f\nt\nf');
  assert.equal(sql("SELECT count(*) FROM rkv.dispatch_claim WHERE incident='i4';",'sender2'),'1');
  assert.equal(sql("SELECT count(*) FROM rkv.approval WHERE action_id IN ('old','new');",'reviewer'),'2');
  checks.push('Unclaimed work requires fresh approval on a distinct revision. A claim permanently excludes another admission.');
  console.log(JSON.stringify({version,checks,recovery,externalWrites:0,commerce:commerce?.stages},null,2));
}
trial().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  for(const child of clients)child.kill();
  if(data && existsSync(join(data,'postmaster.pid')))control('-m','fast','stop');
  rmSync(root,{recursive:true,force:true});
});
