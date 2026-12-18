'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {preview} = require('./run.cjs');
const {apply} = require('./demo/ledger.cjs');

// Local exercise only. A CLI switch simulates review and does not authenticate a manager.
function execute(input,output,db,flag) {
  if(flag!==undefined && flag!=='--approve') throw Error('Unknown approval flag');
  const read = name => JSON.parse(fs.readFileSync(path.join(output,name+'.json'),'utf8'));
  const saved = read('approval');
  const fresh = preview(input,saved.sector,saved.incident);
  for(const [name,expected] of Object.entries(fresh)){
    if(!isDeepStrictEqual(read(name),expected)) throw Error(name+' changed. Rebuild and review the proposal.');
  }
  const {route,fingerprint} = fresh.approval;
  if(route==='none') return {route,created:0,verified:0,existing:0,requested:0};
  if(route==='review' && flag!=='--approve') throw Error('Manager review required. Inspect tasks.json before using --approve.');
  const result=apply(db,{...fresh.tasks,approved:true},fingerprint);
  return {route,...result};
}
if(require.main===module){
  try{
    const args=process.argv.slice(2);
    if(args.length<3||args.length>4)throw Error('Usage: node execute.cjs INPUT_DIR PROPOSAL_DIR FILE.sqlite [--approve]');
    console.log(JSON.stringify(execute(...args),null,2));
  }catch(error){console.error(error.message);process.exitCode=1}
}
module.exports={execute};
