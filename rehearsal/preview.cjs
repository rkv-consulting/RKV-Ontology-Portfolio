'use strict';
const {trials}=require('../team/trials.cjs');
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);
const root=path.join(__dirname,'..','ui','operations');
const mime={html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'};
function signature(r){
 const {revision,tree,generator,elapsedMs,peakRssKiB,...facts}=r;
 return crypto.createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}
async function replay(i,baseline){
 const t=trials[i];
 if(!t)throw Error('Unknown case');
 const {stdout}=await run(process.execPath,[path.join(__dirname,'../allcases.cjs'),'preview',t.id],
  {timeout:60000,killSignal:'SIGKILL',maxBuffer:4000000,env:{}});
 const r=JSON.parse(stdout);
 if(r.id!==t.id||r.diagnostic!=='PASS'||r.status!=='BLOCKED'||signature(r)!==baseline[t.id])
  throw Error('Evidence mismatch');
 const data= require('node:zlib').inflateSync(Buffer.from(r.business.codes,'base64'));
 const actions={};
 if(data.length!==2*t.records)throw Error('Missing rows');
 for(let j=0;j<data.length;j+=2){
  const [name]=r.business.dictionary[data.readUInt16LE(j)];
  actions[name]=(actions[name]||0)+1;
 }
 const {rowEvidence,business,...summary}=r;
 const tuples=require('node:zlib').inflateSync(Buffer.from(rowEvidence.codes,'base64'));
 if(tuples.length!==data.length)throw Error('Unaligned evidence');
 return {...summary,actions,signature:signature(r),ontology:{
  decisions:rowEvidence.dictionary,proposals:business.dictionary,
  decisionCodes:tuples.toString('base64'),proposalCodes:data.toString('base64')
 }};
}
function validateRegistry(baseline){
 const ids=new Set(trials.map(t=>t.id));
 if(ids.size!==240||trials.length!==240||Object.keys(baseline).length!==ids.size||
    trials.some(({id})=>!Object.hasOwn(baseline,id)||typeof baseline[id]!=='string'||
      !/^[a-f0-9]{64}$/.test(baseline[id])))throw Error('Incomplete shift references');
}
function server(){
 const baseline=Object.freeze({...require('./preview-baseline.json')});
 validateRegistry(baseline);
 // Serve a consistent build and fail startup on missing dashboard assets.
 const assets=new Map();
 for(const name of ['index.html','runs.html','mark.svg','type.css','ontology.css',
   'machines.js','network.js','telemetry.js','workspace.js','ontology.js','runs.js']){
  assets.set('/'+name,fs.readFileSync(path.join(root,name)));
 }
 assets.set('/impact-core.js',fs.readFileSync(path.join(__dirname,'../demo/core.js')));
 const samples=JSON.stringify({
  carriers:require('../demo/lab.cjs').dot(),flights:require('../demo/records.cjs').load()
 });
 let busy=false,draining=false;
 const app=require('node:http').createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  function send(code,data,type='application/json'){
   res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});
   res.end(data);
  }
  const host='127.0.0.1:'+req.socket.localPort;
  if(req.headers.host!==host)return send(403,'{}');
  if(draining)return send(503,'{}');
  if(req.method==='GET'){
   if(req.url==='/cases')return send(200,JSON.stringify(trials));
   const route=req.url.split('?')[0];
   if(route==='/readyz')return send(200,JSON.stringify({mode:'synthetic',cases:trials.length,busy}));
   if(route==='/public-samples')return send(200,samples);
   if(route==='/impact.html'||route==='/sample.html'){
    res.writeHead(302,{Location:route==='/impact.html'?'/#impact':'/#network'});return res.end();
   }
   const file=route==='/'?'/index.html':route;
   if(!assets.has(file))return send(404,'{}');
   return send(200,assets.get(file),mime[path.extname(file).slice(1)]);
  }
  const m=/^\/run\/(0|[1-9]\d{0,2})$/.exec(req.url);
  if(req.method!=='POST'||req.headers.origin!=='http://'+host||!m||!trials[+m[1]])return send(403,'{}');
  if(busy){res.setHeader('Retry-After','2');return send(409,'{}')}
  busy=true;
  try{send(200,JSON.stringify(await replay(+m[1],baseline)))}
  catch(e){console.error(e.message.slice(0,160));send(500,'{}')}
  finally{busy=false}
 });
 app.drain=()=>{
  if(draining)return;
  draining=true;
  // Allow the replay deadline plus five seconds to flush its response.
  const deadline=setTimeout(()=>app.closeAllConnections(),65000);
  deadline.unref();
  app.close(()=>clearTimeout(deadline));
 };
 return app;
}
module.exports={signature,replay,server,validateRegistry};
if(require.main===module){
 const app=server();
 for(const signal of ['SIGTERM','SIGINT'])process.once(signal,app.drain);
 app.listen(4174,'127.0.0.1',()=>console.log('http://127.0.0.1:4174/'));
}
