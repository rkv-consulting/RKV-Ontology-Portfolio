'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {run}=require('../run.cjs');
const {execute}=require('../execute.cjs');

function example(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-source-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const input=path.join(dir,'input'), out=path.join(dir,'out');
  fs.cpSync(path.join(__dirname,'../examples/incident'),input,{recursive:true});
  function edit(name,transform) {
    const file=path.join(input,name);
    fs.writeFileSync(file,transform(fs.readFileSync(file,'utf8')));
  }
  return {input,out,edit,db:path.join(dir,'test.sqlite')};
}

const dropK5=s=>s.replace(/^demo,K5,.*$/m,'').replace('\n\n','\n');
test('a missing order blocks the first proposal before the approval threshold can change',t=>{
  const {input,out,edit}=example(t);
  edit('commitments.csv',dropK5);
  assert.throws(()=>run(input,out),/commitments.*missing K5/);
  assert.equal(fs.existsSync(out),false);
});
test('nine rows with a different order are still wrong',t=>{
  const {input,out,edit}=example(t);
  edit('commitments.csv',s=>s.replace(',K5,',',K99,'));
  assert.throws(()=>run(input,out),/commitments.*missing K5/);
});
test('explicit approval cannot override a missing row after preview',t=>{
  const {input,out,db,edit}=example(t);
  run(input,out);
  edit('commitments.csv',dropK5);
  assert.throws(()=>execute(input,out,db,'--approve'),/commitments.*missing K5/);
  assert.equal(fs.existsSync(db),false);
});
test('missing manifest blocks the decision',t=>{
  const {input,out}=example(t);
  fs.unlinkSync(path.join(input,'manifest.json'));
  assert.throws(()=>run(input,out),/Missing manifest/);
});
for (const [name,update,error] of [
  ['duplicate source ID',m=>m.accounts.push('C1'),/Duplicate manifest ID/],
  ['wrong tenant',m=>m.tenant='other',/Wrong manifest tenant/],
  ['source lists missing account',m=>m.accounts.push('C99'),/accounts.*missing C99/],
  ['export contains undeclared order',m=>m.commitments.pop(),/unexpected ID K9/],
  ['malformed list',m=>m.accounts='C1',/Invalid manifest/]
]) test(name,t=>{
  const {input,out,edit}=example(t);
  edit('manifest.json',s=>{const m=JSON.parse(s);update(m);return JSON.stringify(m)});
  assert.throws(()=>run(input,out),error);
  assert.equal(fs.existsSync(out),false);
});
