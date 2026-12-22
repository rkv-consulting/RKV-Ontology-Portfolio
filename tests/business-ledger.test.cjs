'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {plan,save} = require('../lab/business-ledger.cjs');
const {pack} = require('../lab/row-evidence.cjs');
const tenant = 'demo-rkv';

function run(section,records,decision,lots=[]) {
  const batch = {lots,requests:records};
  const rows = records.map(({id})=>[id,decision,null,0,'NOT_INFERRED']);
  const ev = plan({records:records.length,sites:1,scenario:'routine'},[{[section]:batch}],section,rows);
  const stream = require('node:zlib').inflateSync(Buffer.from(ev.codes,'base64'));
  return records.map((_,i)=>ev.dictionary[stream.readUInt16LE(i*2)]);
}

test('property escalates at zero slack without inferring entry',()=>{
  const records = [30001,60000,89999].map((dueAt,i)=>({tenant,id:'S0R'+i,observedAt:0,dueAt,urgent:false}));
  assert.deepEqual(run('property',records,'ROUTINE'),[
    ['REQUEST_ACCESS',1,1],['ESCALATE_NO_ENTRY',0,1],['ESCALATE_NO_ENTRY',-1,1]
  ]);
});

test('technician travel must finish inside the synthetic shift',()=>{
  const records = Array.from({length:16},(_,i)=>({tenant,id:'S0R'+i}));
  const result = run('fieldService',records,'BOOKED');
  assert.deepEqual(result[14],['SIMULATED_VISIT',455,1]);
  assert.deepEqual(result[15],['SHIFT_LIMIT',0,1]);
  assert.equal(result[2][0],'OVERLAP');
});

test('failed lots cannot be picked even with an upstream reservation',()=>{
  const lots = [{tenant,id:'L0',sku:'S0',quality:'fail',onHand:2}];
  const rows = [0,1].map(i=>({tenant,id:'S0R'+i,sku:'S0',lotId:'L0',qty:1}));
  assert.deepEqual(run('manufacturing',rows,'RESERVED',lots).map(x=>x[0]),['QUALITY_HOLD','QUALITY_HOLD']);
});

test('receipt readback rejects duplicates and reordering',()=>{
  const rows = [['S0R0','REVIEW'],['S0R1','REVIEW']];
  const a=['S0R0','duty','HELD',0], b=['S0R1','duty','HELD',0];
  for(const receipts of [[a,a],[b,a],[a,b,['S0R2','duty','HELD',0]]]) {
    assert.throws(()=>pack({seed:1,records:2,sites:1},rows,receipts),/unmatched or reordered/);
  }
});

test('durable publication resists interrupted writes and duplicate saves',t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-ledger-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'business-abandoned.tmp'),'{');
  const read=save(dir,{codes:'abc'});
  assert.throws(()=>save(dir,{codes:'other'}),{code:'EEXIST'});
  assert.deepEqual(read(),{codes:'abc'});
  fs.writeFileSync(path.join(dir,'business.json'),'{');
  assert.throws(read,/changed on disk/);
});

for (const operation of ['unlinkSync','fsyncSync']) {
  test('confirm publication after '+operation+' fails without replacing evidence',t=>{
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-publication-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,'business.json');
    const original=fs[operation];
    const fault=t.mock.method(fs,operation,(arg)=>{
      if(fs.existsSync(file)) throw Error('simulated post-link failure');
      return original(arg);
    });
    const evidence={codes:'abc'};
    assert.throws(()=>save(dir,evidence),{code:'PUBLICATION_UNCONFIRMED',path:file});
    fault.mock.restore();
    const inode=fs.statSync(file).ino;
    assert.throws(()=>save(dir,{codes:'different'}),{code:'EEXIST'});
    assert.deepEqual(save(dir,evidence)(),evidence);
    assert.equal(fs.statSync(file).ino,inode);
  });
}

test('shift includes exact travel boundaries and rejects one minute beyond',()=>{
  const {fitsShift}=require('../lab/business-ledger.cjs');
  assert.deepEqual([4,5,445,446].map(fitsShift),[false,true,true,false]);
});

test('retained reports accept identical retries and refuse partial replacement',t=>{
  const {publish}=require('../lab/business-ledger.cjs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-report-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'allcases-summary.json');
  publish(file,'{}');
  publish(file,'{}');
  assert.throws(()=>publish(file,'{'),{code:'EEXIST'});
  assert.equal(fs.readFileSync(file,'utf8'),'{}');
});

test('confirm a retained shard by its original digest after a cleanup failure',t=>{
  const {publish,confirm,reportLink}=require('../lab/business-ledger.cjs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-confirm-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'allcases-one0.jsonl');
  const fault=t.mock.method(fs,'unlinkSync',()=>{throw Error('simulated failure')});
  let receipt;
  assert.throws(()=>publish(file,'{"elapsedMs":12}\n'),error=>{
    receipt=error.expectedSHA256;
    return error.code==='PUBLICATION_UNCONFIRMED';
  });
  const temp=fs.readdirSync(dir).find(n=>n.endsWith('.tmp'));
  assert(reportLink(dir,temp));
  assert.throws(()=>publish(file,'conflict'),{code:'EEXIST'});
  fault.mock.restore();
  confirm(file,receipt);
  assert.throws(()=>confirm(file,'0'.repeat(64)));
  fs.unlinkSync(path.join(dir,temp));
  fs.copyFileSync(file,path.join(dir,temp));
  assert.equal(reportLink(dir,temp),false);
});

test('failed conflict cleanup preserves the original file and leaves no unrelated temp',t=>{
  const {publish,confirm}=require('../lab/business-ledger.cjs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-conflict-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'allcases-one0.jsonl');
  publish(file,'first');
  const fault=t.mock.method(fs,'unlinkSync',()=>{throw Error('cleanup failure')});
  assert.throws(()=>publish(file,'second'),{code:'EEXIST'});
  fault.mock.restore();
  assert.deepEqual(fs.readdirSync(dir),['allcases-one0.jsonl']);
  assert.equal(fs.readFileSync(file,'utf8'),'first');
  assert.throws(()=>confirm(file,'0'.repeat(64)),{message:'Publication digest mismatch'});
});

test('retry cleans independent copy and double faults retain inspectable evidence', t=>{
  const {publish,reportLink}=require('../lab/business-ledger.cjs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rkv-retry-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'allcases-one0.jsonl');
  publish(file,'first');
  const unlink=t.mock.method(fs,'unlinkSync',()=>{throw Error('unlink failure')});
  publish(file,'first');
  assert.deepEqual(fs.readdirSync(dir),[path.basename(file)]);
  const remove=t.mock.method(fs,'rmSync',()=>{throw Error('remove failure')});
  try {
    for (const bytes of ['first','second']) {
      assert.throws(()=>publish(file,bytes),error=>{
        const retry=bytes==='first';
        assert.equal(error.code,retry?'PUBLICATION_UNCONFIRMED':'EEXIST');
        const detail=retry?error.cause:error;
        assert.equal(detail.cleanupRetry.message,'remove failure');
        assert.equal(fs.readFileSync(detail.orphan,'utf8'),bytes);
        assert.equal(reportLink(dir,path.basename(detail.orphan)),false);
        return true;
      });
    }
    assert.equal(fs.readFileSync(file,'utf8'),'first');
  } finally {
    remove.mock.restore();
    unlink.mock.restore();
  }
});
