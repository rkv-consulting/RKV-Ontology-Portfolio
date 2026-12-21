'use strict';
// Executable automation from QA-PLAN.md. This cannot grant an independent review.
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawnSync}=require('node:child_process');
const lane=process.argv[2];
assert(['A','B'].includes(lane));
assert.equal(process.versions.node.split('.')[0],'24');
process.umask(0o077);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-qa-'+lane+'-'));
console.log(dir);
const head=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();
assert.match(head,/^[0-9a-f]{40}$/);
if(process.env.GITHUB_SHA) assert.equal(head,process.env.GITHUB_SHA);
assert.equal(spawnSync('git',['diff','--quiet','HEAD','--']).status,0);
if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'evidence='+dir+'\n');
const suites=lane==='A'
  ? ['independent-ops','maintenance','manufacturing','ops-matrix','matrix','visits-contract','site-visits','site-boundary','completeness']
  : ['agents','approval','batch','receipt-dispute','desk-http','destination','sync','store','transport','report','rehearsal'];
suites.push(...(lane==='A' ? ['commerce-250','operator-pages','operator-checks'] :
  ['commerce-receipt-integrity','conditional-recovery','revoked-dispatch-race']));
const files=suites.map(n=>'tests/'+n+'.test.cjs');
if(lane==='B') files.push('integrations/feeds/feeds.test.cjs');
const save=(name,text)=>fs.writeFileSync(path.join(dir,name),text,{flag:'wx'});
save('manifest.json',JSON.stringify({head,lane,files,node:process.version,platform:process.platform,
  arch:process.arch,started:new Date().toISOString()},null,2));
function run(name,...args) {
  const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:180000,maxBuffer:16777216,
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,TZ:'UTC'}});
  save(name,r.stdout||'');
  save(name+'.stderr',r.stderr||'');
  if(r.error) throw r.error;
  assert.equal(r.status,0,name+' failed, see evidence directory');
  return r.stdout;
}
const tap=run('tests.tap','--test','--test-concurrency=2','--test-reporter=tap',...files);
for(const field of ['fail','cancelled','skipped','todo']) assert(tap.includes('# '+field+' 0\n'),field);
const n=Number(tap.match(/^# tests (\d+)$/m)?.[1]);
assert(n>=files.length && tap.includes('# pass '+n+'\n'));
if(lane==='A') {
  const ops=JSON.parse(run('ops.json','lab/ops-matrix.cjs'));
  const engine=JSON.parse(run('engine.json','lab/matrix.cjs'));
  assert.equal(ops.cases.length,6);
  assert(engine.verified && engine.cases.length===15);
  for(const size of [250,10000,100000]) {
    for(const domain of ['maintenance','manufacturing']) {
      const x=ops.cases.find(r=>r.domain===domain && r.verifiedRows===size);
      assert(x && Object.values(x.reasons).reduce((a,b)=>a+b,0)===size);
    }
    for(const sector of ['commerce','service','software','manufacturing','advisory']) {
      const x=engine.cases.find(r=>r.sector===sector && r.size===size);
      assert(x && x.runs.length===2 && x.result.total===size);
    }
  }
} else {
  for(const size of [9,10000]) {
    const out=path.join(dir,'pilot-'+size);
    run('metrics-'+size+'.json','lab/pilot.cjs',out,String(size));
    const r=JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8'));
    const m=r.metrics, count=size===9?2:25;
    assert(m.orders===size && m.crashRecovered && r.actions.length===count);
    for(const k of ['approvalCount','ticketPosts','ticketLookups','receiptCount']) assert.equal(m[k],count,k);
    assert.equal(new Set(r.actions.map(a=>a.receipt)).size,count);
    assert(r.actions.every(a=>a.state==='VERIFIED' && a.receipt));
    assert.deepEqual(r.outcomes,[]);
    assert.deepEqual(r.disputes,[]);
    if(size===10000) assert.equal(m.requests,142);
  }
}
save('finished.json',JSON.stringify({head,lane,tests:n,review:'pending',formalCredit:0,finished:new Date().toISOString()}));
console.log(lane,n,'automated checks complete. Independent review still required.');
