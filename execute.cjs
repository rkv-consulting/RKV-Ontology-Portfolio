'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {preview} = require('./run.cjs');
const {apply} = require('./demo/ledger.cjs');

// Local exercise only. A CLI switch simulates review and does not authenticate a manager.
const RECHECKED = Symbol('live feeds rechecked');
// Pulled input is marked twice: source.json exists, and manifest.json says so.
// Either mark is enough to require the live re-check.
function fromFeeds(input) {
  if (fs.existsSync(path.join(input,'source.json'))) return true;
  try { return JSON.parse(fs.readFileSync(path.join(input,'manifest.json'),'utf8'))?.pulled_from_feeds === true; }
  catch { return false; }
}

function execute(input,output,db,flag,proof) {
  if(flag!==undefined && flag!=='--approve') throw Error('Unknown approval flag');
  // A folder pulled from live feeds carries source.json. Its sources can change
  // after the proposal was built, so they must be read again first.
  if(fromFeeds(input) && proof!==RECHECKED) throw Error('This input was pulled from live feeds. Use executeLive so the feeds are checked again before any write.');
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
// For input pulled from the mock feeds. Reads both systems again and requires
// them to match the saved snapshot. A changed, failed or stale feed stops here,
// before the ledger is opened. CSV-only input goes straight to execute.
async function executeLive(input,output,db,flag,options) {
  if(flag!==undefined && flag!=='--approve') throw Error('Unknown approval flag');
  if(!fromFeeds(input)) return execute(input,output,db,flag);
  await require('./integrations/feeds/recheck.cjs').recheck(input,options);
  return execute(input,output,db,flag,RECHECKED);
}
if(require.main===module){
  (async()=>{
    try{
      const args=process.argv.slice(2);
      if(args.length<3||args.length>4)throw Error('Usage: node execute.cjs INPUT_DIR PROPOSAL_DIR FILE.sqlite [--approve]');
      const token=process.env.MOCK_FEED_TOKEN||undefined;
      console.log(JSON.stringify(await executeLive(...args.slice(0,3),args[3],{token}),null,2));
    }catch(error){
      console.error(error.name==='FeedProblem'?'Blocked ('+error.code+'): '+error.message:error.message);
      process.exitCode=1;
    }
  })();
}
module.exports={execute,executeLive};
