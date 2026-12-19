'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {verifiedInput} = require('./integrations/csv/import.cjs');
const model = require('./demo/core.js');
const {summary} = require('./demo/lab.cjs');

function preview(input,sector='commerce',incident='demo-001'){
  const policy = model.defaults(sector);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(incident)) throw Error('Invalid incident ID');
  const rows = verifiedInput(input,'demo');
  const data = model.analyze(rows,policy.hours);
  data.sector = sector;
  const decision = model.plan(data,policy);
  // The imported files are restricted to a fictional rehearsal. Keep the real-input audit read-only.
  // Input pulled from the feeds says which snapshot of each system it came from.
  // Carry that into the evidence so every proposal names its exact sources.
  const sourceFile = path.join(input,'source.json');
  let source;
  if (fs.existsSync(sourceFile)) {
    let feeds;
    try { feeds = JSON.parse(fs.readFileSync(sourceFile,'utf8'))?.feeds; } catch { feeds = null; }
    if (!feeds?.orders || !feeds?.support) throw Error('Invalid source.json. Pull the feeds again.');
    // The address is included so the proposal also fixes WHERE approval will look again.
    source = Object.fromEntries(['orders','support'].map(feed=>{
      const f = feeds[feed];
      return [feed,{url:f.url,snapshot_id:f.snapshot_id,batch_id:f.batch_id,captured_at:f.captured_at,content_sha256:f.content_sha256}];
    }));
  }
  const tasks = decision.selected.map(({customer,count,exposure})=>
    ({customer,count,exposure,owner:model.profiles[sector].owner}));
  const results = {
    summary: summary(data,policy),
    tasks: {tenant:'demo',incident,tasks},
    evidence: {incident,sector,policy,resource:data.resource,customers:data.impacted,...(source&&{source})}
  };
  const route = !tasks.length ? 'none' : decision.cost <= 1200 ? 'automatic' : 'review';
  const fingerprint = require('node:crypto').createHash('sha256')
    .update(JSON.stringify({rows,results,route,version:1})).digest('hex');
  return {...results,approval:{sector,incident,route,fingerprint}};
}

function run(input,output,sector,incident){
  const results=preview(input,sector,incident);
  fs.mkdirSync(output,{mode:0o700});
  try {
    for(const [name,payload] of Object.entries(results))
      fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify(payload,null,2)+'\n',{flag:'wx',mode:0o600});
  } catch(error) {
    fs.rmSync(output,{recursive:true,force:true});
    throw error;
  }
  return results.summary;
}
if (require.main===module) {
  try {
    const args=process.argv.slice(2);
    if(args.length<2||args.length>4)throw Error('Usage: node run.cjs INPUT_DIR NEW_OUTPUT_DIR [sector] [incident]');
    console.log(JSON.stringify(run(...args),null,2));
  } catch(error) {console.error(error.message);process.exitCode=1}
}
module.exports={run,preview};
