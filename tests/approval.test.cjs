const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {run}=require('../run.cjs');
const {execute}=require('../execute.cjs');
function sample(t){
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-review-'));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  const input=path.join(work,'input'),out=path.join(work,'proposal'),db=path.join(work,'demo.sqlite');
  fs.cpSync(path.join(__dirname,'../examples/incident'),input,{recursive:true});
  return {work,input,out,db};
}
test('manager approval is required, replay checks the same rows, replacement IDs invalidate it',t=>{
  const {work,input,out,db}=sample(t);
  run(input,out);
  assert.throws(()=>execute(input,out,db),/review/);
  assert.equal(fs.existsSync(db),false);
  assert.equal(execute(input,out,db,'--approve').created,2);
  assert.equal(execute(input,out,db,'--approve').existing,2);
  const file=path.join(input,'commitments.csv');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(',K1,',',K10,'));
  // The source itself declares the replacement. The old approval must still fail.
  const manifest=path.join(input,'manifest.json');
  fs.writeFileSync(manifest,fs.readFileSync(manifest,'utf8').replace('"K1"','"K10"'));
  assert.throws(()=>execute(input,out,db,'--approve'),/changed/);
  const next=path.join(work,'next');
  run(input,next);
  assert.throws(()=>execute(input,next,db,'--approve'),/changed/);
});
test('an existing ticket invalidates a proposal, then one low cost task can run automatically',t=>{
  const {work,input,out,db}=sample(t);
  run(input,out);
  const file=path.join(input,'accounts.csv');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('C7,false','C7,true'));
  assert.throws(()=>execute(input,out,db,'--approve'),/changed/);
  const next=path.join(work,'next');
  run(input,next);
  assert.equal(execute(input,next,db).created,1);
});
test('edited task payload fails before any approval',t=>{
  const {input,out,db}=sample(t);
  run(input,out);
  fs.writeFileSync(path.join(out,'tasks.json'),'{}');
  assert.throws(()=>execute(input,out,db,'--approve'),/changed/);
  assert.equal(fs.existsSync(db),false);
});
test('no qualifying cases create no ledger',t=>{
  const {input,out,db}=sample(t);
  const file=path.join(input,'accounts.csv');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replaceAll('false','true'));
  run(input,out);
  assert.equal(execute(input,out,db).route,'none');
  assert.equal(fs.existsSync(db),false);
});
test('10,000 generated orders survive both CSVs, decision, write and replay',t=>{
  const {input,out,db}=sample(t);
  const model=require('../demo/core.js');
  const accounts=new Map(), commitments=[];
  const lines=['tenant,id,customer,resource,planned,due,amount,state'];
  for(const row of model.rows('commerce',10000,42)){
    const {tenant,id,customer,resource,planned,due,amount,state,ticket}=row;
    lines.push([tenant,id,customer,resource,planned,due,amount,state].join(','));
    commitments.push(id);
    accounts.set(customer,[tenant,customer,ticket].join(','));
  }
  fs.writeFileSync(path.join(input,'manifest.json'),JSON.stringify({tenant:'demo',commitments,accounts:[...accounts.keys()]}));
  fs.writeFileSync(path.join(input,'commitments.csv'),lines.join('\n'));
  fs.writeFileSync(path.join(input,'accounts.csv'),['tenant,customer,ticket',...accounts.values()].join('\n'));
  assert.deepEqual(run(input,out),require('../demo/evidence/demo/summary.json').summary);
  assert.equal(execute(input,out,db,'--approve').created,25);
  const replay=execute(input,out,db,'--approve');
  assert.deepEqual([replay.created,replay.verified],[0,25]);
});
