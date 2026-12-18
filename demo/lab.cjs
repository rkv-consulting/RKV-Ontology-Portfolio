'use strict';
const fs=require('node:fs'),path=require('node:path'),M=require('./core.js');
function dot(){
 const data=fs.readFileSync(path.join(__dirname,'data','dot.csv'),'utf8').trim().split(/\r?\n/).slice(1);
 return data.map(s=>{const [period,entity,a,b]=s.split(',');return {period,entity,total:Number(a),affected:Number(b)}})
}
function summary(d,p){
 const r=M.plan(d,p);
 return {sector:d.sector,rows:d.total,delay_hours:d.delay,unrelated:d.unrelated,closed:d.closed,already_late:d.prelate,within_buffer:d.safe,
   hit_rows:d.affected,customers:d.impacted.length,exposed_cents:d.exposure,expected_loss_cents:Math.round(r.atRisk),
   existing_tickets:r.existing,eligible:r.eligible,selected:r.selected.length,projected_net_cents:Math.round(r.net)}
}
function write(folder,name,data){
 fs.writeFileSync(path.join(folder,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
}
function run(args){
 const [mode,folder,a,b,c,e]=args;
 if(!['benchmark','simulate','audit'].includes(mode)||!folder)throw Error('Usage: node lab.cjs benchmark OUT | simulate OUT [sector n seed delayHours] | audit OUT input.json');
 const out=path.resolve(folder);
 if(fs.existsSync(out))throw Error('Choose a new output folder.');
 fs.mkdirSync(out,{mode:0o700});
 if(mode==='benchmark'){
  const entries=[];
  for(const sector of Object.keys(M.profiles)){
   for(const n of (sector==='commerce'?[250,10000,100000,1000000]:[250,10000,100000])){
    const p=M.defaults(sector),t=performance.now(),d=M.fixture(sector,n,42,p.hours);
    const r=summary(d,p);r.elapsed_ms=Number((performance.now()-t).toFixed(2));
    if(d.unrelated+d.closed+d.prelate+d.safe+d.affected!==n)throw Error('Count mismatch');
    entries.push(r);console.log(sector,n,r.hit_rows,r.customers,r.elapsed_ms+' ms');
   }
  }
  write(out,'benchmark.json',{node:process.version,platform:process.platform,arch:process.arch,seed:42,entries});
  write(out,'observed.json',M.publicTotals(dot()));return
 }
 let d,p;
 if(mode==='simulate'){
   const sector=a||'commerce',n=Number(b||10000),seed=Number(c||42);
   p=M.defaults(sector);p.hours=Number(e??24);
   d=M.fixture(sector,n,seed,p.hours);
   if(n<=10000)write(out,'input.json',{tenant:'demo',resource:'R1',sector,assumptions:p,rows:[...M.rows(sector,n,seed)]});
   write(out,'tasks.json',M.taskBatch(d,M.plan(d,p)));
 }else{
   const data=JSON.parse(fs.readFileSync(a,'utf8'));
   if(!Object.hasOwn(M.profiles,data.sector)||!Array.isArray(data.rows)||!data.rows.length||!data.tenant||!data.resource)throw Error('Incomplete input');
   p=data.assumptions;d=M.analyze(data.rows,p.hours,data.tenant,data.resource);d.sector=data.sector
 }
 const report={synthetic:mode==='simulate',assumptions:p,summary:summary(d,p)};
 write(out,'summary.json',report);
 write(out,'affected.json',d.impacted);
 console.log(report);
}
if(require.main===module){try{run(process.argv.slice(2))}catch(err){console.error(err.message);process.exitCode=1}}
module.exports={run,dot,summary};
