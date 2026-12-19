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
const {inventory}=require('../lab/restore-inventory.cjs');

const now=Date.parse('2026-12-19T06:45:02.000Z');
const customers=['C1','C2'];

function fingerprint(dir) {
  return fs.readdirSync(dir).sort().map(name=>[name,
    createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex')]);
}

// A real ReviewQueue and ConditionalDesk. `backupAfter` sets how many tickets
// the live queue has sent when the offline backup copy is taken.
async function scenario(t,{backupAfter}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-inventory-'));
  const rows=customers.map((c,i)=>({tenant:'demo',id:'K'+i,customer:c,resource:'R1',
    amount:35000,state:'open',planned:10,due:11,ticket:false}));
  const view=assess({rows,pin:{captured_at:new Date(now).toISOString(),
    time_origin:'2026-12-19T00:00:00.000Z'},asOf:now,validUntil:now+3600000});
  view.version='snapshot-1';
  const live=path.join(dir,'queue.sqlite'),ledger=path.join(dir,'recovery.sqlite');
  const receiver=path.join(dir,'desk.sqlite');
  const desk=new ConditionalDesk(receiver,()=>view.version);
  const options={clock:()=>now,read:async()=>view,isCurrent:v=>v===view.version,
    allow:(actor,role,tenant)=>actor===role && tenant==='demo',
    desk:{create:(k,p,v)=>{
      if(backupAfter==='claim' && keys.length===1) fs.copyFileSync(live,ledger);
      return desk.create(k,p,v);
    },lookup:k=>desk.lookup(k)}};
  let queue=new ReviewQueue(live,options);
  t.after(()=>{queue?.close();desk.close();fs.rmSync(dir,{recursive:true,force:true});});
  const keys=[];
  for(const [i,customer] of customers.entries()) {
    if(i===backupAfter){queue.close();fs.copyFileSync(live,ledger);queue=new ReviewQueue(live,options);}
    const {key,proposal}=await queue.propose('propose',customer);
    queue.review('approve',key,proposal.token,true);
    await queue.dispatch('dispatch',key);
    assert.equal(await queue.reconcileAsync('verify',key),'VERIFIED');
    keys.push(key);
  }
  queue.close();queue=null;
  if(backupAfter>=customers.length) fs.copyFileSync(live,ledger);
  // Fence the offline copy with the existing recovery path before inventory.
  new ReviewQueue(ledger,{...options,restoreActor:'verify'}).close();
  assert.equal(desk.count(),customers.length);
  return {dir,ledger,receiver,keys,desk};
}

function edit(file,sql,...args) {
  const db=new DatabaseSync(file);
  try { db.prepare(sql).run(...args); } finally { db.close(); }
}
function forbidden(result,s) {
  const text=JSON.stringify(result);
  for(const secret of [s.dir,...s.keys,'C1','C2','SD-','exposure','Error','SQLITE'])
    assert.equal(text.includes(secret),false,'output leaked '+secret);
  assert.equal(result.release,'NOT_AUTHORIZED');
  assert.equal(result.writes,'NONE');
}
function run(s,...given) {
  const input=given.length?given[0]:{ledger:s.ledger,receiver:s.receiver};
  const before=fingerprint(s.dir);
  const result=inventory(input);
  assert.deepEqual(fingerprint(s.dir),before,'inventory changed a file');
  forbidden(result,s);
  console.log(JSON.stringify(result));
  return result;
}
const zero={matched:0,receiptUnconfirmed:0,payloadMismatch:0,receiptMismatch:0,
  receiverOnlyMissingFromBackup:0,ledgerOnly:0,unsentLocal:0,disputed:0};

test('actual before-claim backup missing the second ticket holds',async t=>{
  const s=await scenario(t,{backupAfter:1});
  const r=run(s);
  assert.equal(r.status,'HOLD');
  assert.deepEqual(r.counts,{...zero,ledgerActions:1,receiverTickets:2,keysCompared:2,
    matched:1,receiverOnlyMissingFromBackup:1});
  assert.deepEqual(r.holds,['HOLD_RECEIVER_ONLY_MISSING_FROM_BACKUP']);
});

test('backup taken before any claim holds both receiver tickets',async t=>{
  const s=await scenario(t,{backupAfter:0});
  const r=run(s);
  assert.deepEqual(r.counts,{...zero,ledgerActions:0,receiverTickets:2,keysCompared:2,
    receiverOnlyMissingFromBackup:2});
  assert.equal(r.status,'HOLD');
});

for(const n of [1,2]) test('clean run '+n+': full backup reports no discrepancy and still no release',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const r=run(s);
  assert.deepEqual(r,{status:'NO_DISCREPANCY',counts:{...zero,ledgerActions:2,receiverTickets:2,
    keysCompared:2,matched:2},holds:[],release:'NOT_AUTHORIZED',writes:'NONE'});
  assert.deepEqual(run(s),r,'repeat inventory differs');
});

const controls=[
  ['payload mismatch',s=>edit(s.receiver,
    "UPDATE sandbox_tickets SET body=json_set(body,'$.exposureCents',35001) WHERE action_key=?",s.keys[1]),
    {matched:1,payloadMismatch:1},'HOLD_PAYLOAD_MISMATCH'],
  ['receipt mismatch',s=>edit(s.ledger,'UPDATE actions SET receipt=? WHERE key=?','SD-99',s.keys[0]),
    {matched:1,receiptMismatch:1},'HOLD_RECEIPT_MISMATCH'],
  ['ledger-only action',s=>edit(s.receiver,'DELETE FROM sandbox_tickets WHERE action_key=?',s.keys[1]),
    {matched:1,ledgerOnly:1},'HOLD_LEDGER_ONLY_NO_RECEIVER_TICKET'],
  ['receipt not yet confirmed',s=>edit(s.ledger,"UPDATE actions SET state='UNKNOWN',receipt=NULL WHERE key=?",s.keys[0]),
    {matched:1,receiptUnconfirmed:1},'HOLD_RECEIPT_UNCONFIRMED'],
  ['disputed receipt',s=>edit(s.ledger,
    "INSERT INTO receipt_disputes(holder,claimant,receipt,actor,at) VALUES(?,?,'SD-1','verify','2026-12-19T06:45:02.000Z')",
    s.keys[0],s.keys[1]),{disputed:2},'HOLD_DISPUTED_RECEIPT'],
];
for(const [name,mutate,expected,hold] of controls) test('failing control: '+name,async t=>{
  const s=await scenario(t,{backupAfter:2});
  mutate(s);
  const r=run(s);
  assert.equal(r.status,'HOLD');
  assert.deepEqual(r.counts,{...zero,ledgerActions:2,
    receiverTickets:expected.ledgerOnly?1:2,keysCompared:2,...expected});
  assert.deepEqual(r.holds,[hold]);
});

const refusals=[
  ['unfenced copy',s=>edit(s.ledger,'DROP TABLE recovery_hold'),'REFUSED_UNFENCED_LEDGER'],
  ['non-demo tenant',s=>edit(s.ledger,
    "UPDATE actions SET proposal=json_set(proposal,'$.payload.tenant','acme') WHERE key=?",s.keys[0]),
    'REFUSED_NON_DEMO_TENANT'],
  ['tampered proposal',s=>edit(s.ledger,
    "UPDATE actions SET proposal=json_set(proposal,'$.payload.exposureCents',1) WHERE key=?",s.keys[0]),
    'REFUSED_LEDGER_INTEGRITY'],
  ['invalid receiver JSON',s=>{
    const db=new DatabaseSync(s.receiver);
    try {
      db.exec('ALTER TABLE sandbox_tickets RENAME TO old; CREATE TABLE sandbox_tickets(id INTEGER PRIMARY KEY, action_key TEXT, body TEXT)');
      db.prepare("INSERT INTO sandbox_tickets VALUES(1,?,'{not json')").run(s.keys[0]);
    } finally { db.close(); }
  },'REFUSED_RECEIVER_ROW'],
  ['missing receiver table',s=>edit(s.receiver,'DROP TABLE sandbox_tickets'),'REFUSED_RECEIVER_SCHEMA'],
  ['corrupt ledger file',s=>fs.writeFileSync(s.ledger,'not a database at all, '.repeat(200)),'REFUSED_LEDGER_UNREADABLE'],
];
for(const [name,mutate,code] of refusals) test('refuses '+name+' without raw errors',async t=>{
  const s=await scenario(t,{backupAfter:2});
  mutate(s);
  assert.deepEqual(run(s),{status:'REFUSED',counts:null,holds:[code],release:'NOT_AUTHORIZED',writes:'NONE'});
});

test('refuses credential, environment or malformed arguments',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const base={ledger:s.ledger,receiver:s.receiver};
  for(const input of [undefined,null,[],'x',{...base,token:'synthetic'},{...base,env:{}},
    {ledger:s.ledger},{ledger:s.ledger,receiver:s.ledger},{...base,receiver:'file:///x'},
    {...base,receiver:path.join(s.dir,'absent.sqlite')},{...base,ledger:s.dir}]) {
    const r=run(s,input);
    assert.equal(r.status,'REFUSED');
    assert.match(r.holds[0],/^REFUSED_(INVALID_ARGUMENTS|SAME_FILE|FILE_UNAVAILABLE)$/);
  }
  assert.equal(fs.existsSync(path.join(s.dir,'absent.sqlite')),false);
});

test('after-claim backup holds a surviving ticket without confirmed receipt',async t=>{
  const s=await scenario(t,{backupAfter:'claim'});
  const db=new DatabaseSync(s.ledger,{readOnly:true});
  try {assert.equal(db.prepare('SELECT state FROM actions WHERE key=?').get(s.keys[1]).state,'DISPATCHING');}
  finally {db.close();}
  const r=run(s);
  assert.deepEqual(r.holds,['HOLD_RECEIPT_UNCONFIRMED']);
  assert.equal(r.counts.receiptUnconfirmed,1);
  assert.equal(r.counts.matched,1);
});

test('duplicate ledger rows cannot collapse into a clean comparison',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const db=new DatabaseSync(s.ledger);
  try {db.exec(`ALTER TABLE actions RENAME TO prior;
    CREATE TABLE actions AS SELECT * FROM prior;
    INSERT INTO actions SELECT * FROM prior LIMIT 1;`);}
  finally {db.close();}
  assert.equal(run(s).status,'REFUSED');
});

test('hard-linked aliases must be refused before reading tables',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const alias=path.join(s.dir,'alias');
  fs.linkSync(s.ledger,alias);
  assert.deepEqual(run(s,{ledger:s.ledger,receiver:alias}).holds,['REFUSED_SAME_FILE']);
});

test('reject getters before consulting either path',async t=>{
  const s=await scenario(t,{backupAfter:2});
  let reads=0;
  assert.equal(run(s,{get ledger(){reads++;return s.ledger;},receiver:s.receiver}).status,'REFUSED');
  assert.equal(reads,0);
});

test('both inventory handles explicitly request read-only opens',async t=>{
  const s=await scenario(t,{backupAfter:2});
  const pathId=require.resolve('../lab/restore-inventory.cjs');
  const cached=require.cache[pathId],sqlite=require('node:sqlite'),flags=[];
  try {
    sqlite.DatabaseSync=class extends DatabaseSync {
      constructor(file,opts){flags.push(opts?.readOnly);super(file,opts);}
    };
    delete require.cache[pathId];
    const isolated=require(pathId);
    assert.equal(isolated.inventory({ledger:s.ledger,receiver:s.receiver}).status,'NO_DISCREPANCY');
    assert.deepEqual(flags,[true,true]);
  } finally {
    sqlite.DatabaseSync=DatabaseSync;
    require.cache[pathId]=cached;
  }
});
