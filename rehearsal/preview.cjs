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
  {timeout:60000,maxBuffer:4000000,env:{}});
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
function server(){
 const baseline=require('./preview-baseline.json');
 let busy=false;
 return require('node:http').createServer(async(req,res)=>{
  function send(code,data,type='application/json'){
   res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});
   res.end(data);
  }
  const host='127.0.0.1:'+req.socket.localPort;
  if(req.headers.host!==host)return send(403,'{}');
  if(req.method==='GET'){
   if(req.url==='/cases')return send(200,JSON.stringify(trials));
   const route=req.url.split('?')[0];
   if(route==='/impact-core.js')return send(200,fs.readFileSync(path.join(__dirname,'../demo/core.js')),mime.js);
   if(route==='/public-samples')return send(200,JSON.stringify({
    carriers:require('../demo/lab.cjs').dot(),flights:require('../demo/records.cjs').load()
   }));
   if(route==='/impact.html'||route==='/sample.html'){
    res.writeHead(302,{Location:route==='/impact.html'?'/#impact':'/#network'});return res.end();
   }
   const file=route==='/'?'index.html':route.slice(1);
   const match=/^[a-z0-9-]+\.(html|css|svg|js)$/.exec(file);
   if(!match||!fs.existsSync(path.join(root,file)))return send(404,'{}');
   return send(200,fs.readFileSync(path.join(root,file)),mime[match[1]]);
  }
  const m=/^\/run\/(0|[1-9]\d{0,2})$/.exec(req.url);
  if(req.method!=='POST'||req.headers.origin!=='http://'+host||!m||!trials[+m[1]])return send(403,'{}');
  if(busy)return send(409,'{}');
  busy=true;
  try{send(200,JSON.stringify(await replay(+m[1],baseline)))}
  catch(e){console.error(e.message.slice(0,160));send(500,'{}')}
  finally{busy=false}
 });
}
module.exports={signature,replay,server};
if(require.main===module)server().listen(4174,'127.0.0.1',()=>console.log('http://127.0.0.1:4174/'));
