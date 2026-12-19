'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const Impact=require('../demo/core.js');
const {ImpactIndex}=require('../lab/impact.cjs');
const {ImpactJournal}=require('../lab/impact-journal.cjs');
const JOURNAL=path.join(__dirname,'..','lab','impact-journal.cjs');
const tenant='demo';
const lex=(a,b)=>a<b?-1:a>b?1:0;
// Independent oracle: full demo/core.js analyze over the current rows.
const oracle=(rows,delay,resource='R1')=>{
  const r=Impact.analyze([...rows.values()],delay,tenant,resource);
  return {lateOrders:r.affected,exposedCents:r.exposure,groups:r.impacted.map(g=>
    ({customer:g.customer,exposureCents:g.exposure,orderIds:g.items.map(i=>i.id).sort(lex),ticket:g.ticket}))};
};
const batch=(revision,changes)=>({tenant,revision,complete:true,changes});
const lateRow=(id,customer,amount,ticket=false)=>({tenant,id,customer,resource:'R1',planned:10,due:12,amount,state:'open',ticket});
const dirs=[];
require('node:test').after(()=>{for(const dir of dirs)fs.rmSync(dir,{recursive:true,force:true})});
const tmp=()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'impact-journal-'));
  dirs.push(dir);return path.join(dir,'j.sqlite');
};
const raw=file=>new DatabaseSync(file);
const pages=file=>{const d=raw(file);try{return d.prepare('SELECT count(*) n FROM journal_pages').get().n}finally{d.close()}};
const tamper=(file,sql,...args)=>{const d=raw(file);try{d.prepare(sql).run(...args)}finally{d.close()}};

// Deterministic revision stream over a sector source: corrections, transfers, deletions, inserts.
function stream(sector,n,revs){
  const all=[...Impact.rows(sector,n,7)],model=new Map(all.map(r=>[r.id,r])),out=[batch(1,all)];
  let x=4242,nextId=1;const rnd=k=>{x=(x*16807)%2147483647;return Math.floor(x*k/2147483647)};
  const models=[new Map(model)];
  for(let rev=2;rev<=revs;rev++){
    const ids=[...model.keys()],used=new Set(),changes=[];
    for(let k=0;k<1+rnd(6);k++){
      const id=ids[rnd(ids.length)];if(used.has(id))continue;used.add(id);
      const old=model.get(id),kind=rnd(4);
      if(kind===0)changes.push({tenant,id,remove:true});
      else if(kind===1)changes.push({...old,amount:rnd(500000),due:old.planned+rnd(49)-1});
      else if(kind===2)changes.push({...old,state:['open','cancelled','completed'][rnd(3)]});
      else changes.push(lateRow('J'+(nextId++),old.customer,rnd(90000),old.ticket));
    }
    for(const c of changes)c.remove?model.delete(c.id):model.set(c.id,c);
    out.push(batch(rev,changes));models.push(new Map(model));
  }
  return {batches:out,models};
}

test('restart replays committed pages once and equals full analyze',()=>{
  const file=tmp(),delay=24,{batches,models}=stream('commerce',1500,30);
  const j=new ImpactJournal(file,delay),mem=new ImpactIndex(delay);
  for(const b of batches){j.apply(structuredClone(b));mem.apply(structuredClone(b))}
  assert.deepEqual(j.snapshot(),oracle(models.at(-1),delay));
  j.close();
  assert.throws(()=>j.snapshot(),/closed/);
  for(let round=0;round<2;round++){ // reopen twice: no page is written or applied twice
    const k=new ImpactJournal(file,delay);
    assert.equal(k.revision,30);assert.equal(pages(file),30);
    assert.deepEqual(k.snapshot(),mem.snapshot());
    assert.deepEqual(k.snapshot(),oracle(models.at(-1),delay));
    assert.equal(k.apply(structuredClone(batches[0])).replayed,true);
    assert.equal(k.apply(structuredClone(batches[17])).replayed,true);
    assert.throws(()=>k.apply(batch(5,[lateRow('Q1','C1',1)])),/already applied/);
    assert.equal(pages(file),30);assert.equal(k.revision,30);
    k.close();
  }
  const k=new ImpactJournal(file,delay);
  k.apply(batch(31,[lateRow('NEW1','CN',123)]));
  const m=new Map(models.at(-1));m.set('NEW1',lateRow('NEW1','CN',123));
  k.close();
  const z=new ImpactJournal(file,delay);
  assert.equal(z.revision,31);assert.deepEqual(z.snapshot(),oracle(m,delay));z.close();
});

test('wrong scope fails closed and leaves the journal intact',()=>{
  const file=tmp();
  const j=new ImpactJournal(file,5,'R1');j.apply(batch(1,[lateRow('A1','C1',100)]));j.close();
  assert.throws(()=>new ImpactJournal(file,6,'R1'),/Wrong journal scope/);
  assert.throws(()=>new ImpactJournal(file,5,'R2'),/Wrong journal scope/);
  assert.throws(()=>new ImpactJournal(file,337),/Invalid delay/);
  assert.throws(()=>new ImpactJournal(file,5,'bad scope'),/Invalid delay or scope/);
  tamper(file,"UPDATE journal_meta SET v=replace(v,'\"tenant\":\"demo\"','\"tenant\":\"other\"')");
  assert.throws(()=>new ImpactJournal(file,5,'R1'),/Wrong journal scope/);
  tamper(file,"UPDATE journal_meta SET v=replace(v,'\"tenant\":\"other\"','\"tenant\":\"demo\"')");
  const k=new ImpactJournal(file,5,'R1');assert.equal(k.snapshot().exposedCents,100);assert.equal(pages(file),1);k.close();
});

test('gaps and corrupt pages fail closed at open',()=>{
  const fresh=()=>{const file=tmp(),j=new ImpactJournal(file,5);
    j.apply(batch(1,[lateRow('A1','C1',100)]));j.apply(batch(2,[lateRow('A2','C2',200)]));
    j.apply(batch(3,[lateRow('A3','C3',300)]));j.close();return file};
  const cases=[
    ['DELETE FROM journal_pages WHERE revision=2',/Journal gap/],
    ['DELETE FROM journal_pages WHERE revision=1',/Journal gap/],
    ["INSERT INTO journal_pages SELECT 5,digest,body FROM journal_pages WHERE revision=3",/Journal gap/],
    ["UPDATE journal_pages SET body=replace(body,'200','201') WHERE revision=2",/does not match its digest/],
    ["UPDATE journal_pages SET body='not json' WHERE revision=2",/not JSON/],
    ["UPDATE journal_pages SET body='{}' WHERE revision=2",/does not match its digest/],
  ];
  for(const [sql,re] of cases){const file=fresh();tamper(file,sql);assert.throws(()=>new ImpactJournal(file,5),re,sql)}
  // A page with a self-consistent digest but invalid content is still rejected by validation.
  const file=fresh(),d=raw(file),crypto=require('node:crypto');
  const changes=[{...lateRow('A2','C2',-1)}];
  d.prepare('UPDATE journal_pages SET body=?,digest=? WHERE revision=2').run(JSON.stringify(changes),
    crypto.createHash('sha256').update(JSON.stringify([2,changes])).digest('hex'));d.close();
  assert.throws(()=>new ImpactJournal(file,5),/page 2 rejected: Invalid USD cents/);
  // Not a SQLite file at all.
  const junk=tmp();fs.writeFileSync(junk,Buffer.alloc(8192,7));
  assert.throws(()=>new ImpactJournal(junk,5),/Journal unreadable/);
});

test('a live journal that sees a gap, rewrite or truncation refuses all further work',()=>{
  for(const [sql,who] of [['DELETE FROM journal_pages WHERE revision=1','j'],
    ["UPDATE journal_pages SET digest='x' WHERE revision=2",'j'],
    ["INSERT INTO journal_pages SELECT 9,digest,body FROM journal_pages WHERE revision=2",'j'],
    ['DELETE FROM journal_pages WHERE revision=3','w']]){
    const file=tmp(),j=new ImpactJournal(file,5),w=new ImpactJournal(file,5);
    j.apply(batch(1,[lateRow('A1','C1',100)]));j.apply(batch(2,[lateRow('A2','C2',200)]));
    w.apply(batch(3,[lateRow('A3','C3',300)])); // independent writer; j has not seen 3 yet
    const x=who==='j'?j:w;
    tamper(file,sql);
    assert.throws(()=>x.snapshot(),who==='w'?/Journal truncated/:/Journal (gap|corruption)/,sql);
    assert.throws(()=>x.apply(batch(4,[lateRow('A4','C4',1)])),/Journal unavailable/,sql);
    assert.throws(()=>x.snapshot(),/Journal unavailable/,sql);
    j.close();w.close();
    assert.equal(pages(file),sql.startsWith('INSERT')?4:sql.startsWith('DELETE')?2:3,sql);
  }
});

test('rejected and uncommitted batches roll back memory and disk',()=>{
  const file=tmp(),j=new ImpactJournal(file,5);
  j.apply(batch(1,[lateRow('A1','C1',100),lateRow('A2','C2',200,true)]));
  const frozen=JSON.stringify(j.snapshot());
  const same=()=>{assert.equal(JSON.stringify(j.snapshot()),frozen);assert.equal(j.revision,1);assert.equal(pages(file),1)};
  const good=lateRow('A1','C1',5000);
  for(const [c,re] of [
    [{...lateRow('A3','C1',1),tenant:'other'},/Foreign/],[{...lateRow('A3','C1',1),amount:1.5},/cents/],
    [{tenant,id:'ZZ',remove:true},/Unknown order/],[lateRow('A3','C1',1,true),/Conflicting ticket/],
    [lateRow('A4','C9',Number.MAX_SAFE_INTEGER),/cents/],[{...lateRow('A3','C1',1),note:1},/Malformed order/]])
  {assert.throws(()=>j.apply(batch(2,[good,c])),re);same()}
  assert.throws(()=>j.apply(batch(3,[good])),/Expected revision 2/);same();
  assert.throws(()=>j.apply({...batch(2,[good]),complete:false}),/Incomplete/);same();
  // The durable write itself fails: the accepted in-memory revision must be dropped.
  tamper(file,"CREATE TRIGGER no_space BEFORE INSERT ON journal_pages BEGIN SELECT RAISE(ABORT,'disk full'); END");
  assert.throws(()=>j.apply(batch(2,[good])),/disk full/);same();
  tamper(file,'DROP TRIGGER no_space');
  assert.equal(j.apply(batch(2,[good])).replayed,false);
  assert.equal(j.snapshot().exposedCents,5200);
  j.close();
  const k=new ImpactJournal(file,5);assert.equal(k.snapshot().exposedCents,5200);assert.equal(k.revision,2);k.close();
});

test('money stays exact through disk at the integer limit',()=>{
  const file=tmp(),j=new ImpactJournal(file,5),rows=new Map();
  const big=[];for(let i=0;i<900;i++)big.push(lateRow('M'+i,'C'+(i%7),1e10-i));
  j.apply(batch(1,big));for(const r of big)rows.set(r.id,r);
  const before=j.snapshot();assert.equal(before.exposedCents,900*1e10-899*900/2);
  assert.throws(()=>j.apply(batch(2,[lateRow('X','CX',Number.MAX_SAFE_INTEGER-1)])),/cents/);
  j.close();
  const k=new ImpactJournal(file,5);
  assert.deepEqual(k.snapshot(),before);assert.deepEqual(k.snapshot(),oracle(rows,5));
  assert.ok(Number.isSafeInteger(k.snapshot().exposedCents));k.close();
});

test('independent writers on one file are serialized and readers catch up',()=>{
  const file=tmp(),a=new ImpactJournal(file,5),b=new ImpactJournal(file,5),rows=new Map();
  const put=(j,rev,r)=>{const out=j.apply(batch(rev,[r]));rows.set(r.id,r);return out};
  put(a,1,lateRow('A1','C1',100));
  put(b,2,lateRow('B1','C2',200));          // b catches up to 1 before writing 2
  assert.deepEqual(a.snapshot(),oracle(rows,5)); // a catches up to 2 on read
  assert.equal(a.revision,2);
  assert.throws(()=>a.apply(batch(2,[lateRow('A9','C1',1)])),/already applied with different content/);
  assert.equal(b.apply(batch(2,[lateRow('B1','C2',200)])).replayed,true);
  put(a,3,lateRow('A2','C1',300));
  assert.throws(()=>b.apply(batch(3,[lateRow('B2','C2',1)])),/already applied/);
  assert.deepEqual(b.snapshot(),a.snapshot());assert.equal(pages(file),3);
  a.close();b.close();
});

const run=(args,onLine)=>new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,['--no-warnings','-e',WORKER,JOURNAL,...args.map(String)],{stdio:['ignore','pipe','pipe']});
  let out='',err='';
  p.stdout.on('data',d=>{out+=d;if(onLine)onLine(out,p)});p.stderr.on('data',d=>err+=d);
  p.on('error',reject);p.on('close',(code,signal)=>resolve({code,signal,out,err}));
});
// Child: append `count` one-row batches for customer `who`, retrying when another writer wins a revision.
const WORKER=`
const {ImpactJournal}=require(process.argv[1]);
const fs=require('node:fs');
const [file,who,count,pause]=process.argv.slice(2);
const j=new ImpactJournal(file,5);
process.stdout.write('ready\\n');
while(!fs.existsSync(file+'.go'));          // start barrier so writers overlap
for(let i=0;i<+count;i++){
  const row={tenant:'demo',id:who+'_'+i,customer:'C'+who,resource:'R1',planned:10,due:12,amount:1000+i,state:'open',ticket:false};
  for(;;){
    try{const r=j.apply({tenant:'demo',revision:j.revision+1,complete:true,changes:[row]});
      process.stdout.write(r.revision+'\\n');break}
    catch(e){if(!/already applied|Expected revision/.test(e.message))throw e;process.stdout.write('retry\\n')}
  }
  if(+pause){const t=Date.now()+(+pause);while(Date.now()<t);}
}
j.close();`;

test('concurrent processes never lose, duplicate or reorder a revision',async()=>{
  const file=tmp();new ImpactJournal(file,5).close();
  const workers=['W1','W2','W3','W4'],count=15;let ready=0;
  const results=await Promise.all(workers.map(w=>run([file,w,count,1],(out,p)=>{
    if(!p.ready&&out.startsWith('ready\n')){p.ready=true;if(++ready===workers.length)fs.writeFileSync(file+'.go','')}})));
  for(const r of results)assert.equal(r.code,0,r.err);
  const lines=r=>r.out.trim().split('\n').filter(l=>/^\d+$/.test(l)).map(Number);
  const retries=results.reduce((n,r)=>n+r.out.split('\n').filter(l=>l==='retry').length,0);
  // Writers really overlapped: some worker's revisions are not one contiguous block.
  assert.ok(results.some(r=>{const v=lines(r);return v.at(-1)-v[0]!==v.length-1}),'no interleaving observed');
  console.log('# concurrent writers: retries',retries,'per worker',results.map(r=>lines(r).join(',')).join(' | '));
  const revs=results.flatMap(lines).sort((a,b)=>a-b);
  assert.deepEqual(revs,Array.from({length:workers.length*count},(_,i)=>i+1));
  const rows=new Map();for(const w of workers)for(let i=0;i<count;i++)rows.set(w+'_'+i,lateRow(w+'_'+i,'C'+w,1000+i));
  const j=new ImpactJournal(file,5);
  assert.equal(j.revision,60);assert.equal(pages(file),60);
  assert.deepEqual(j.snapshot(),oracle(rows,5));j.close();
});

test('a killed writer leaves exactly its committed prefix',async()=>{
  const file=tmp();new ImpactJournal(file,5).close();
  let seen=0;
  const r=await run([file,'K',10000,2],(out,p)=>{if(out.startsWith('ready\n')&&!fs.existsSync(file+'.go'))fs.writeFileSync(file+'.go','');
    seen=out.trim().split('\n').filter(l=>/^\d+$/.test(l)).length;if(seen>=25&&!p.killed)p.kill('SIGKILL')});
  assert.equal(r.signal,'SIGKILL');
  const j=new ImpactJournal(file,5),n=j.revision;
  assert.ok(n>=25&&n<10000,'committed '+n);
  assert.equal(pages(file),n);
  const rows=new Map();for(let i=0;i<n;i++)rows.set('K_'+i,lateRow('K_'+i,'CK',1000+i));
  assert.deepEqual(j.snapshot(),oracle(rows,5));
  j.apply(batch(n+1,[lateRow('after','CK',1)]));j.close();
  const reopened=new ImpactJournal(file,5);assert.equal(reopened.revision,n+1);reopened.close();
});

for(const [name,sql,live] of [
  ['lost final page',"DELETE FROM journal_pages WHERE revision=2",false],
  ['lost scope',"DELETE FROM journal_meta WHERE k='scope'",false],
  ['changed scope',"UPDATE journal_meta SET v='bad' WHERE k='scope'",true],
  ['changed older body',"UPDATE journal_pages SET body='[]' WHERE revision=1",true]
])test('refuse '+name,()=>{
  const file=tmp(),j=new ImpactJournal(file,5);
  j.apply(batch(1,[lateRow('A1','C1',100)]));
  j.apply(batch(2,[lateRow('A2','C2',200)]));
  if(!live)j.close();
  tamper(file,sql);
  try{
    if(live){
      assert.throws(()=>j.snapshot(),/scope|corruption/);
      assert.throws(()=>j.snapshot(),/unavailable/);
    }else assert.throws(()=>new ImpactJournal(file,5),/scope|truncated/);
  }finally{j.close()}
});
