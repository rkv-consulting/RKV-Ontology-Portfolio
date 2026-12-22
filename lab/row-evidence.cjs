'use strict';
// Lossless dictionary encoding of ordered decision tuples. Row IDs are derived
// from the frozen ordinal only after checking the actual ID and site.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const digest=b=>createHash('sha256').update(b).digest('hex');

function pack(t,rows,readback){
  assert.equal(rows.length,t.records);
  const dictionary=[],codes=new Map(),bytes=Buffer.alloc(2*rows.length);
  let cursor=0;
  for(let i=0;i<rows.length;i++){
    const [id,decision,reason,amount,access]=rows[i];
    assert.equal(id,'S'+((i+t.seed)%t.sites)+'R'+i);
    const result=readback[cursor];
    const linked=result?.[0]===id;
    if(linked)cursor++;
    const tuple=[decision,reason,amount,access,...(linked?result.slice(1):[])];
    const key=JSON.stringify(tuple);
    if(!codes.has(key)){
      assert(dictionary.length<65536);
      codes.set(key,dictionary.length);
      dictionary.push(tuple);
    }
    bytes.writeUInt16LE(codes.get(key),2*i);
  }
  assert.equal(cursor,readback.length,'unmatched or reordered receipt');
  return {dictionary,codes:require('node:zlib').deflateSync(bytes).toString('base64'),sha256:digest(bytes)};
}
module.exports={pack};
