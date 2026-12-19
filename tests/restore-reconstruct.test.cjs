'use strict';
// Synthetic, offline, demo tenant only. Every file lives in a disposable temp dir.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ReviewQueue}=require('../lab/queue.cjs');
const {ConditionalDesk}=require('../lab/destination.cjs');
const {assess}=require('../integrations/http/preview.cjs');
const inventoryModule=require('../lab/restore-inventory.cjs');
const {reconstructionCheck}=inventoryModule;

const now=Date.parse('2026-12-19T06:45:02.000Z');
const lossAt=new Date(now+1000).toISOString();
const stamp=new Date(now).toISOString();
const customers=['C1','C2'];

function fingerprint(dir) {
  return fs.readdirSync(dir).sort().map(name=>[name,
    createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex')]);
}

// An independent observer records each proposal as it is made, in its own
// file, and seals the capture before the loss. It never touches the queue.
function capture(file) {
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE proposal_evidence(seq INTEGER PRIMARY KEY, key TEXT NOT NULL,
    proposal TEXT NOT NULL, captured_at TEXT NOT NULL)`);
  return {
    record:p=>db.prepare('INSERT INTO proposal_evidence(key,proposal,captured_at) VALUES(?,?,?)')
      .run(p.key,JSON.stringify(p),stamp),
    seal:()=>{db.exec('CREATE TABLE evidence_seal(id INTEGER PRIMARY KEY CHECK(id=1), sealed_at TEXT NOT NULL)');
      db.prepare('INSERT INTO evidence_seal VALUES(1,?)').run(stamp);db.close();},
  };
}

// A real ReviewQueue and ConditionalDesk. `backupAfter` sets how many tickets
// the live queue has sent when the offline backup copy is taken; 'claim' takes
// it after the second ticket is claimed and before its desk write.
async function scenario(t,{backupAfter}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-reconstruct-'));
  const rows=customers.map((c,i)=>({tenant:'demo',id:'K'+i,customer:c,resource:'R1',
    amount:35000,state:'open',planned:10,due:11,ticket:false}));
  const view=assess({rows,pin:{captured_at:stamp,time_origin:'2026-12-19T00:00:00.000Z'},
    asOf:now,validUntil:now+3600000});
  view.version='snapshot-1';
  const live=path.join(dir,'queue.sqlite'),ledger=path.join(dir,'recovery.sqlite');
  const receiver=path.join(dir,'desk.sqlite'),evidence=path.join(dir,'evidence.sqlite');
  const desk=new ConditionalDesk(receiver,()=>view.version);
  const observer=capture(evidence);
  const keys=[],tokens=[];
  const options={clock:()=>now,read:async()=>view,isCurrent:v=>v===view.version,
    allow:(actor,role,tenant)=>actor===role && tenant==='demo',
    desk:{create:(k,p,v)=>{
      if(backupAfter==='claim' && keys.length===1) fs.copyFileSync(live,ledger);
      return desk.create(k,p,v);
    },lookup:k=>desk.lookup(k)}};
  let queue=new ReviewQueue(live,options);
  t.after(()=>{queue?.close();desk.close();fs.rmSync(dir,{recursive:true,force:true});});
  for(const [i,customer] of customers.entries()) {
    if(i===backupAfter){queue.close();fs.copyFileSync(live,ledger);queue=new ReviewQueue(live,options);}
    const {key,proposal}=await queue.propose('propose',customer);
    observer.record(proposal);
    queue.review('approve',key,proposal.token,true);
    await queue.dispatch('dispatch',key);
    assert.equal(await queue.reconcileAsync('verify',key),'VERIFIED');
    keys.push(key);tokens.push(proposal.token);
  }
  observer.seal();
  queue.close();queue=null;
  if(backupAfter>=customers.length) fs.copyFileSync(live,ledger);
  // The loss: only the fenced offline copy, the desk and the capture survive.
  fs.rmSync(live);
  new ReviewQueue(ledger,{...options,restoreActor:'verify'}).close();
  assert.equal(desk.count(),customers.length);
  return {dir,ledger,receiver,evidence,keys,tokens};
}

function edit(file,sql,...args) {
  const db=new DatabaseSync(file);
  try { db.prepare(sql).run(...args); } finally { db.close(); }
}
function rows(file,sql,...args) {
  const db=new DatabaseSync(file,{readOnly:true});
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}
function forbidden(result,s) {
  const text=JSON.stringify(result);
  for(const secret of [s.dir,...s.keys,...s.tokens,'C1','C2','SD-','exposure','Error','SQLITE','demo/'])
    assert.equal(text.includes(secret),false,'output leaked '+secret);
  assert.equal(result.release,'NOT_AUTHORIZED');
  assert.equal(result.writes,'NONE');
  assert.equal(result.permissions,'NOT_RECREATED');
  assert.equal(result.actionsCreated,0);
}
function run(s,...given) {
  const input=given.length?given[0]:{ledger:s.ledger,receiver:s.receiver,evidence:s.evidence};
  const before=fingerprint(s.dir);
  const result=reconstructionCheck(input,lossAt);
  assert.deepEqual(fingerprint(s.dir),before,'check changed a file');
  forbidden(result,s);
  console.log(JSON.stringify(result));
  return result;
}
const zeroCounts={matched:0,receiptUnconfirmed:0,payloadMismatch:0,receiptMismatch:0,
  receiverOnlyMissingFromBackup:0,ledgerOnly:0,unsentLocal:0,disputed:0};
const zeroR={evidenceRows:2,evidenceKeys:2,missing:0,exactCandidates:0,conflicting:0,duplicate:0,
  absent:0,evidenceLedgerAgree:0,evidenceLedgerConflict:0,evidenceOnly:0};

test('inventory retains the two-file contract alongside the aggregate reconstruction check',async t=>{
  assert.deepEqual(Reflect.ownKeys(inventoryModule).sort(),['HOLDS','inventory','reconstructionCheck']);
  const s=await scenario(t,{backupAfter:2});
  const r=inventoryModule.inventory({ledger:s.ledger,receiver:s.receiver});
  assert.deepEqual(r,{status:'NO_DISCREPANCY',counts:{...zeroCounts,ledgerActions:2,receiverTickets:2,
    keysCompared:2,matched:2},holds:[],release:'NOT_AUTHORIZED',writes:'NONE'});
  // The two-file inventory still refuses a third argument.
  assert.deepEqual(inventoryModule.inventory({ledger:s.ledger,receiver:s.receiver,evidence:s.evidence}).holds,
    ['REFUSED_INVALID_ARGUMENTS']);
});

test('actual before-claim backup: missing ticket has one exact candidate, still held',async t=>{
  const s=await scenario(t,{backupAfter:1});
  const r=run(s);
  assert.equal(r.status,'HOLD');
  assert.deepEqual(r.counts,{...zeroCounts,ledgerActions:1,receiverTickets:2,keysCompared:2,
    matched:1,receiverOnlyMissingFromBackup:1});
  assert.deepEqual(r.reconstruction,{...zeroR,missing:1,exactCandidates:1,evidenceLedgerAgree:1});
  assert.deepEqual(r.holds,['HOLD_RECEIVER_ONLY_MISSING_FROM_BACKUP','HOLD_RECONSTRUCTION_CANDIDATE_REVIEW']);
  // Nothing was recreated: the backup still lacks the missing action.
  assert.equal(rows(s.ledger,'SELECT key FROM actions').length,1);
});

test('backup before any claim: both missing tickets are exact candidates',async t=>{
  const s=await scenario(t,{backupAfter:0});
  const r=run(s);
  assert.deepEqual(r.reconstruction,{...zeroR,missing:2,exactCandidates:2});
  assert.equal(r.counts.receiverOnlyMissingFromBackup,2);
  assert.equal(r.status,'HOLD');
});

test('actual after-claim backup: nothing missing, receipt hold preserved',async t=>{
  const s=await scenario(t,{backupAfter:'claim'});
  assert.equal(rows(s.ledger,'SELECT state FROM actions WHERE key=?',s.keys[1])[0].state,'DISPATCHING');
  const r=run(s);
  assert.deepEqual(r.reconstruction,{...zeroR,evidenceLedgerAgree:2});
  assert.deepEqual(r.holds,['HOLD_RECEIPT_UNCONFIRMED']);
});

for(const n of [1,2]) test('clean run '+n+': full backup and agreeing evidence, still no release',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const r=run(s);
  assert.deepEqual(r,{status:'NO_DISCREPANCY',counts:{...zeroCounts,ledgerActions:2,receiverTickets:2,
    keysCompared:2,matched:2},reconstruction:{...zeroR,evidenceLedgerAgree:2},holds:[],
    release:'NOT_AUTHORIZED',writes:'NONE',permissions:'NOT_RECREATED',actionsCreated:0});
  assert.deepEqual(run(s),r,'repeat check differs');
});

// Negative controls on the missing ticket of a before-claim backup.
const missingControls=[
  ['conflicting payload',s=>edit(s.evidence,
    "UPDATE proposal_evidence SET proposal=json_set(proposal,'$.payload.exposureCents',1) WHERE key=?",s.keys[1]),
    {conflicting:1},'HOLD_EVIDENCE_CONFLICT'],
  ['conflicting token',s=>edit(s.evidence,
    "UPDATE proposal_evidence SET proposal=json_set(proposal,'$.token','0') WHERE key=?",s.keys[1]),
    {conflicting:1},'HOLD_EVIDENCE_CONFLICT'],
  ['conflicting evidence body with re-signed token',s=>{
    // Self-consistent token over altered evidence still must match the receiver payload.
    const {digest}=require('../integrations/http/pair.cjs');
    const [row]=rows(s.evidence,'SELECT proposal FROM proposal_evidence WHERE key=?',s.keys[1]);
    const p=JSON.parse(row.proposal);
    p.payload.orderIds=['forged'];
    p.token=digest({key:p.key,payload:p.payload,evidence:p.evidence});
    edit(s.evidence,'UPDATE proposal_evidence SET proposal=? WHERE key=?',JSON.stringify(p),s.keys[1]);
  },{conflicting:1},'HOLD_EVIDENCE_CONFLICT'],
  ['duplicate identical evidence',s=>edit(s.evidence,
    'INSERT INTO proposal_evidence(key,proposal,captured_at) SELECT key,proposal,captured_at FROM proposal_evidence WHERE key=?',
    s.keys[1]),{duplicate:1},'HOLD_EVIDENCE_DUPLICATE',3],
  ['absent evidence',s=>edit(s.evidence,'DELETE FROM proposal_evidence WHERE key=?',s.keys[1]),
    {absent:1},'HOLD_EVIDENCE_ABSENT',1],
];
for(const [name,mutate,expected,hold,evidenceRows=2] of missingControls) test('negative control: '+name,async t=>{
  const s=await scenario(t,{backupAfter:1});
  mutate(s);
  const r=run(s);
  assert.equal(r.status,'HOLD');
  assert.deepEqual(r.reconstruction,{...zeroR,evidenceRows,evidenceKeys:evidenceRows===1?1:2,
    missing:1,evidenceLedgerAgree:1,...expected});
  assert.deepEqual(r.holds,['HOLD_RECEIVER_ONLY_MISSING_FROM_BACKUP',hold].sort());
  assert.equal(r.reconstruction.exactCandidates,0);
});

test('negative control: evidence that disagrees with the surviving backup is held',async t=>{
  const s=await scenario(t,{backupAfter:2});
  edit(s.evidence,"UPDATE proposal_evidence SET proposal=json_set(proposal,'$.payload.exposureCents',2) WHERE key=?",s.keys[0]);
  const r=run(s);
  assert.deepEqual(r.reconstruction,{...zeroR,evidenceLedgerAgree:1,evidenceLedgerConflict:1});
  assert.deepEqual(r.holds,['HOLD_EVIDENCE_DISAGREES_WITH_BACKUP']);
});

test('negative control: evidence for unsent proposals is counted only',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const [row]=rows(s.evidence,'SELECT proposal FROM proposal_evidence WHERE key=?',s.keys[0]);
  const p=JSON.parse(row.proposal);
  p.payload.customer='C9';p.key=p.key.replace(/C1$/,'C9');
  edit(s.evidence,'INSERT INTO proposal_evidence(key,proposal,captured_at) VALUES(?,?,?)',p.key,JSON.stringify(p),stamp);
  const r=run(s);
  assert.deepEqual(r.reconstruction,{...zeroR,evidenceRows:3,evidenceKeys:3,evidenceLedgerAgree:2,evidenceOnly:1});
  assert.equal(r.status,'NO_DISCREPANCY');
});

test('no raw recovery readers exported',()=>{
  assert.equal(Reflect.has(inventoryModule,'internals'),false);
});
test('require an independent loss cutoff',async t=>{
  const s=await scenario(t,{backupAfter:1});
  for(const cutoff of [undefined,'invalid',stamp]){
    const result=reconstructionCheck({ledger:s.ledger,receiver:s.receiver,evidence:s.evidence},cutoff);
    forbidden(result,s);
    assert.equal(result.status,'REFUSED');
  }
});
const refusals=[
  ['post-loss seal',s=>edit(s.evidence,"UPDATE evidence_seal SET sealed_at='2026-12-20T00:00:00.000Z'"),'REFUSED_EVIDENCE_CUTOFF'],
  ['mixed-case queue table',s=>edit(s.evidence,'CREATE TABLE Actions(key TEXT)'),'REFUSED_EVIDENCE_NOT_INDEPENDENT'],
  ['unsealed capture',s=>edit(s.evidence,'DROP TABLE evidence_seal'),'REFUSED_EVIDENCE_UNSEALED'],
  ['bad seal time',s=>edit(s.evidence,"UPDATE evidence_seal SET sealed_at='later'"),'REFUSED_EVIDENCE_UNSEALED'],
  ['evidence captured after the seal',s=>edit(s.evidence,
    "UPDATE proposal_evidence SET captured_at='2026-12-19T07:00:00.000Z' WHERE key=?",s.keys[1]),
    'REFUSED_EVIDENCE_ROW'],
  ['capture that is a queue copy',s=>{fs.copyFileSync(s.ledger,s.evidence);},'REFUSED_EVIDENCE_SCHEMA'],
  ['capture with a queue table',s=>edit(s.evidence,'CREATE TABLE actions(key TEXT)'),'REFUSED_EVIDENCE_NOT_INDEPENDENT'],
  ['non-demo evidence',s=>edit(s.evidence,
    "UPDATE proposal_evidence SET proposal=json_set(proposal,'$.payload.tenant','acme') WHERE key=?",s.keys[1]),
    'REFUSED_NON_DEMO_TENANT'],
  ['evidence key mismatch',s=>edit(s.evidence,"UPDATE proposal_evidence SET key='demo/x' WHERE key=?",s.keys[1]),
    'REFUSED_EVIDENCE_ROW'],
  ['invalid evidence JSON',s=>edit(s.evidence,"UPDATE proposal_evidence SET proposal='{not json' WHERE key=?",s.keys[1]),
    'REFUSED_EVIDENCE_ROW'],
  ['corrupt evidence file',s=>fs.writeFileSync(s.evidence,'not a database at all, '.repeat(200)),'REFUSED_EVIDENCE_UNREADABLE'],
  ['unfenced backup',s=>edit(s.ledger,'DROP TABLE recovery_hold'),'REFUSED_UNFENCED_LEDGER'],
];
for(const [name,mutate,code] of refusals) test('refuses '+name+' without raw errors',async t=>{
  const s=await scenario(t,{backupAfter:1});
  mutate(s);
  assert.deepEqual(run(s),{status:'REFUSED',counts:null,reconstruction:null,holds:[code],
    release:'NOT_AUTHORIZED',writes:'NONE',permissions:'NOT_RECREATED',actionsCreated:0});
});

test('refuses malformed, credential, aliased or getter arguments',async t=>{
  const s=await scenario(t,{backupAfter:1});
  const base={ledger:s.ledger,receiver:s.receiver,evidence:s.evidence};
  const alias=path.join(s.dir,'alias');
  fs.linkSync(s.evidence,alias);
  let reads=0;
  for(const input of [undefined,null,[],'x',{ledger:s.ledger,receiver:s.receiver},
    {...base,token:'synthetic'},{...base,env:{}},{...base,evidence:s.ledger},{...base,evidence:s.receiver},
    {...base,evidence:'file:///x'},{...base,evidence:path.join(s.dir,'absent.sqlite')},{...base,evidence:s.dir},
    {...base,ledger:alias,evidence:s.evidence},{...base,receiver:alias},
    {ledger:s.ledger,receiver:s.receiver,get evidence(){reads++;return s.evidence;}}]) {
    const r=run(s,input);
    assert.equal(r.status,'REFUSED');
    assert.match(r.holds[0],/^REFUSED_(INVALID_ARGUMENTS|SAME_FILE|FILE_UNAVAILABLE)$/);
  }
  assert.equal(reads,0);
  assert.equal(fs.existsSync(path.join(s.dir,'absent.sqlite')),false);
});

test('all three handles explicitly request read-only opens',async t=>{
  const s=await scenario(t,{backupAfter:1});
  const ids=['../lab/restore-inventory.cjs'].map(m=>require.resolve(m));
  const cached=ids.map(id=>require.cache[id]),sqlite=require('node:sqlite'),flags=[];
  try {
    sqlite.DatabaseSync=class extends DatabaseSync {
      constructor(file,opts){flags.push(opts?.readOnly);super(file,opts);}
    };
    for(const id of ids) delete require.cache[id];
    const isolated=require(ids[0]);
    assert.equal(isolated.reconstructionCheck({ledger:s.ledger,receiver:s.receiver,evidence:s.evidence},lossAt).status,'HOLD');
    assert.deepEqual(flags,[true,true,true]);
  } finally {
    sqlite.DatabaseSync=DatabaseSync;
    ids.forEach((id,i)=>{require.cache[id]=cached[i];});
  }
});
