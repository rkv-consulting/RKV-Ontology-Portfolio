'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {evidence,render,renderSession,sample}=require('../lab/shift.cjs');
const {createDownloadHandler}=require('../lab/shift-download.cjs');
const {createShiftSessionHandler}=require('../lab/shift-session.cjs');

// In-process only: the handler gets plain request and response objects, so no
// port is opened and nothing leaves the process.
function call(handler,{method='GET',url='/shift',headers={}}={}) {
  const out={status:0,headers:null,body:null,writes:0};
  handler({method,url,headers,resume(){}},{
    writeHead(status,h){ out.writes++; out.status=status; out.headers=Object.fromEntries(Object.entries(h).map(([k,v])=>[k.toLowerCase(),String(v)])); },
    end(body){ out.body=String(body); }
  });
  assert.equal(out.writes,1,'exactly one response head');
  return out;
}
const sha=s=>createHash('sha256').update(s).digest('hex');
const INSTANT=Date.parse('2026-12-18T14:00:00Z'),ZONE='America/New_York';

// Static render compatibility: digests captured from render() before the
// page() refactor in archive db08ba89.
{
  const i=sample(),p={active:true,tenant:i.tenant,role:'supervisor'};
  assert.equal(sha(render(i,p,INSTANT,ZONE)),'e40c314b1e46a750c97fea92f7709a68b384812ddfb76d4bcb31c34221e9b416');
  assert.equal(sha(render(i,{...p,role:'field-dispatcher'},INSTANT,'UTC')),'13a88cccc0b91fc23fb28284999910b787fbf4468bf6fbc5359ea46f307dcd6c');
}

const tenants=Array.from({length:24},(_,i)=>'demo-'+i);
const input=i=>{
  const tenant=tenants[i],other=tenants[(i+1)%tenants.length];
  return {tenant,scope:'demo',
    commerce:{orders:[{tenant,id:'ORD-'+i,lines:[{lineId:'L1',qty:8,coveredQty:6,reversedQty:0}]},
      {tenant:other,id:'FOREIGN-ORD',lines:[{lineId:'L1',qty:1,coveredQty:0,reversedQty:0}]}]},
    fieldService:{slots:[{tenant,id:'AM',capacity:1}],requests:[{tenant,id:'VISIT-'+i,slotId:'AM',eligible:true,declined:false},
      {tenant:other,id:'FOREIGN-VISIT',slotId:'AM',eligible:true,declined:false}]},
    property:{requests:[{tenant,id:'PROP-'+i,unit:'U'+i,category:'heating',urgent:true},{tenant:other,id:'FOREIGN-PROP',unit:'UX',category:'heating',urgent:true}]},
    manufacturing:{lots:[{tenant,id:'LOT-'+i,sku:'A',quality:'hold'}],inventory:[{tenant,sku:'A',onHand:20}],
      reservations:[{tenant,id:'RES-'+i,sku:'A',lotId:'LOT-'+i,qty:4}]}};
};
const ROLES=['supervisor','commerce-case-analyst','field-dispatcher','property-coordinator','quality-planner'];
const GROUPS={supervisor:['commerce','fieldService','property','manufacturing'],'commerce-case-analyst':['commerce'],
  'field-dispatcher':['fieldService'],'property-coordinator':['property'],'quality-planner':['manufacturing']};
const SPOOF={'x-tenant':'demo-1','x-role':'supervisor','x-scope':'all',authorization:'Bearer synthetic',
  cookie:'role=supervisor; tenant=demo-1','x-forwarded-user':'supervisor','if-none-match':'*',
  'if-modified-since':'Thu, 01 Jan 1970 00:00:00 GMT','cache-control':'max-age=999',accept:'application/json'};
const PAGE_FAIL=/^(Not found|Method not allowed|Not available)$/;
const JSON_FAIL=/^\{"error":"(Not found|Method not allowed|Not available)"\}$/;

// Expected page: the static render() with only the download href changed.
const DATA_HREF=/href="data:application\/json;charset=utf-8,[^"]*"/;
function expectedPage(data,p,at=INSTANT) {
  const html=render(data,p,at,ZONE);
  assert.equal((html.match(DATA_HREF)||[]).length,1);
  return html.replace(DATA_HREF,'href="/shift.json"');
}
function safe(r,type) {
  assert.equal(r.headers['cache-control'],'private, no-store');
  assert.equal(r.headers['x-content-type-options'],'nosniff');
  assert.equal(r.headers['content-type'],type);
  assert.equal(Number(r.headers['content-length']),Buffer.byteLength(r.body));
  for(const h of ['etag','last-modified','set-cookie','access-control-allow-origin']) assert.equal(r.headers[h],undefined,h);
}
function pageOk(r,data,p) {
  assert.equal(r.status,200); safe(r,'text/html; charset=utf-8');
  assert.equal(r.headers['content-disposition'],undefined);
  assert.equal(withoutGuard(r.body),expectedPage(data,p),'same layout and scoped link');
  assert.equal(r.body,renderSession(data,p,INSTANT,ZONE));
  assert.doesNotMatch(r.body,/data:|%7B%22|base64|FOREIGN/,'no inline encoded evidence or foreign rows');
  assert.match(r.body,/<a download="shift.json" href="\/shift.json">Download scoped evidence<\/a>/);
}
function jsonOk(r,data,p) {
  assert.equal(r.status,200); safe(r,'application/json; charset=utf-8');
  assert.equal(r.headers['content-disposition'],'attachment; filename="shift.json"');
  assert.deepEqual(JSON.parse(r.body),evidence(data,p));
  assert.doesNotMatch(r.body,/FOREIGN|"counts"|"excluded"|"scope"/);
}
function pageFailed(r,status) {
  assert.equal(r.status,status); safe(r,'text/plain; charset=utf-8');
  assert.match(r.body,PAGE_FAIL);
}
function jsonFailed(r,status) {
  assert.equal(r.status,status); safe(r,'application/json; charset=utf-8');
  assert.equal(r.headers['content-disposition'],undefined);
  assert.match(r.body,JSON_FAIL);
}

// The full invariant suite for one handler factory. Returns counts.
function verify(factory,digest) {
  let calls=0,checks=0,cur;
  const handler=factory(()=>{ calls++; return cur; },INSTANT,ZONE);
  for(const i of tenants.keys()) {
    const tenant=tenants[i],data=input(i);
    const p={tenant,active:true,role:'supervisor'};
    cur={input:data,principal:p};
    for(const role of ROLES) {
      p.role=role; let before=calls;
      const r=call(handler);
      assert.equal(calls,before+1,'resolveCurrent once per page request');
      pageOk(r,data,p); digest.update(r.body); checks++;
      const s=call(handler,{headers:SPOOF});
      assert.equal(s.status,200,'spoofed or conditional page request must not alter the response');
      assert.equal(s.body,r.body); checks++;
      before=calls;
      const d=call(handler,{url:'/shift.json',headers:SPOOF});
      assert.equal(calls,before+1,'resolveCurrent once per download request');
      jsonOk(d,data,p); assert.deepEqual(JSON.parse(d.body).groups.map(g=>g.name),GROUPS[role]);
      digest.update(d.body); checks++;
    }
    // Revocation between page and download: page served, then the download is refused.
    p.role='supervisor'; pageOk(call(handler),data,p);
    p.active=false; jsonFailed(call(handler,{url:'/shift.json'}),403); checks++;
    pageFailed(call(handler),403); checks++;
    p.active='true'; jsonFailed(call(handler,{url:'/shift.json'}),403); checks++;
    p.active=true; pageOk(call(handler),data,p); checks++;
    // Scope change between page and download: supervisor page, narrowed download.
    p.role='supervisor'; const wide=call(handler); pageOk(wide,data,p);
    assert.match(wide.body,new RegExp('ORD-'+i+'\\b'));
    p.role='property-coordinator';
    const narrow=call(handler,{url:'/shift.json'}); jsonOk(narrow,data,p);
    assert.deepEqual(JSON.parse(narrow.body).groups.map(g=>g.name),['property']);
    assert.doesNotMatch(narrow.body,/ORD-|VISIT-|RES-|LOT-/); checks++;
    // Widening also applies at once.
    p.role='supervisor'; jsonOk(call(handler,{url:'/shift.json'}),data,p); checks++;
    p.role='unknown-role'; pageFailed(call(handler),403); jsonFailed(call(handler,{url:'/shift.json'}),403); checks+=2;
    // Tenant change between page and download.
    p.role='supervisor'; pageOk(call(handler),data,p);
    const j=(i+5)%tenants.length;
    cur={input:input(j),principal:p}; jsonFailed(call(handler,{url:'/shift.json'}),403); checks++;
    cur={input:input(j),principal:{tenant:tenants[j],active:true,role:'field-dispatcher'}};
    const t=call(handler,{url:'/shift.json'}); jsonOk(t,input(j),cur.principal);
    assert.match(t.body,new RegExp('"VISIT-'+j+'"')); assert.doesNotMatch(t.body,new RegExp('"VISIT-'+i+'"')); checks++;
    cur={input:data,principal:p};
    // Request shape errors never reach the resolver.
    const before=calls;
    for(const url of ['/shift?role=supervisor','/shift?','/shift/','/SHIFT','/shift#x','/','//shift','/shift.html','/shift%3Frole=x'])
      { pageFailed(call(handler,{url,headers:SPOOF}),404); checks++; }
    for(const method of ['POST','PUT','DELETE','HEAD','OPTIONS','PATCH','get']) {
      const r=call(handler,{method}); pageFailed(r,405); assert.equal(r.headers.allow,'GET');
      const d=call(handler,{method,url:'/shift.json'}); jsonFailed(d,405); assert.equal(d.headers.allow,'GET'); checks+=2;
    }
    jsonFailed(call(handler,{url:'/shift.json?role=supervisor',headers:SPOOF}),404); checks++;
    assert.equal(calls,before,'invalid requests must not call resolveCurrent');
  }
  // Errors stay generic on both paths.
  const secret='SECRET-DETAIL-'+Math.random();
  const bad=[()=>{ throw Error(secret); },()=>null,()=>undefined,()=>secret,()=>Promise.resolve(cur),
    ()=>({input:{tenant:'demo-0',scope:'other'},principal:{tenant:'demo-0',active:true,role:'supervisor'}}),
    ()=>({input:input(0)}),()=>({principal:{tenant:'demo-0',active:true,role:'supervisor'}})];
  const statuses=[];
  for(const resolver of bad) {
    const h=factory(resolver,INSTANT,ZONE);
    const r=call(h); statuses.push(r.status);
    assert.ok(r.status===403||r.status===500); pageFailed(r,r.status);
    const d=call(h,{url:'/shift.json'}); jsonFailed(d,d.status);
    for(const x of [r,d]) assert.doesNotMatch(x.body,new RegExp(secret+'|stack|Error|scope|tenant'));
    checks+=2;
  }
  assert.throws(()=>factory('not a function',INSTANT,ZONE),TypeError);
  assert.throws(()=>factory(()=>cur,'not a time',ZONE),TypeError);
  return {checks,calls,statuses};
}

// Failing controls: each breaks one property the suite must catch.
const realPage=(c,instant,zone,href)=>renderSession(c.input,c.principal,instant,zone);
const controls={
  // Pins the scope seen when the page was served and reuses it for the download.
  pinsPageScope:(resolve,instant,zone)=>{ let pinned;
    const h=createShiftSessionHandler(()=>pinned??=resolve(),instant,zone);
    return (req,res)=>{ if(req.url==='/shift') pinned=undefined; return h(req,res); }; },
  // Serves the static render with the evidence inlined as a data URI.
  inlinesData:(resolve,instant,zone)=>{ const h=createShiftSessionHandler(resolve,instant,zone);
    return (req,res)=>{ if(req.url!=='/shift'||req.method!=='GET') return h(req,res);
      try{ const c=resolve(); const body=render(c.input,c.principal,instant,zone);
        res.writeHead(200,{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':'text/html; charset=utf-8','Content-Length':Buffer.byteLength(body)}); res.end(body);
      }catch{ h(req,res); } }; },
  // Lets a request header choose the role for the page.
  trustsSpoofedHeader:(resolve,instant,zone)=>(req,res)=>createShiftSessionHandler(()=>{ const c=resolve();
    return req.headers['x-role']&&c&&c.principal?{...c,principal:{...c.principal,role:req.headers['x-role']}}:c; },instant,zone)(req,res),
  // Confirms a cached page on If-None-Match.
  answers304:(resolve,instant,zone)=>{ const h=createShiftSessionHandler(resolve,instant,zone);
    return (req,res)=>req.url==='/shift'&&req.headers['if-none-match']?(res.writeHead(304,{'Cache-Control':'private, no-store','Content-Length':0}),res.end('')):h(req,res); },
  // Drops no-store on the page.
  cacheablePage:(resolve,instant,zone)=>{ const h=createShiftSessionHandler(resolve,instant,zone);
    return (req,res)=>h(req,{...res,writeHead:(s,hd)=>res.writeHead(s,req.url==='/shift'?{...hd,'Cache-Control':'private, max-age=60'}:hd),end:b=>res.end(b)}); },
  // Echoes the internal error message on the page.
  leaksErrors:(resolve,instant,zone)=>{ const h=createShiftSessionHandler(resolve,instant,zone);
    return (req,res)=>{ if(req.url!=='/shift'||req.method!=='GET') return h(req,res);
      let status=200,body;
      try{ body=realPage(resolve(),instant,zone,'/shift.json'); }catch(e){ status=e?.message==='Access denied'?403:500; body=String(e?.message); }
      res.writeHead(status,{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':status===200?'text/html; charset=utf-8':'text/plain; charset=utf-8','Content-Length':Buffer.byteLength(body)}); res.end(body); }; }
};

const digest=createHash('sha256');
const result=verify(createShiftSessionHandler,digest);
const reasons={};
for(const [name,control] of Object.entries(controls))
  assert.throws(()=>verify(control,createHash('sha256')),e=>{ assert.ok(e instanceof assert.AssertionError,name+': '+e); reasons[name]=e.message.split('\n')[0]; return true; });
assert.equal(Object.keys(reasons).length,Object.keys(controls).length);
// The reused download handler is the same code path: its responses match.
{
  const i=input(0),cur={input:i,principal:{tenant:i.tenant,active:true,role:'supervisor'}};
  const a=call(createShiftSessionHandler(()=>cur,INSTANT,ZONE),{url:'/shift.json'}),b=call(createDownloadHandler(()=>cur),{url:'/shift.json'});
  assert.deepEqual(a,b);
}
console.log(JSON.stringify({checks:result.checks,resolverCalls:result.calls,errorStatuses:result.statuses,
  controlsCaught:Object.keys(reasons).length,reasons,tenants:tenants.length,roles:ROLES.length,digest:digest.digest('hex')}));

// A misconfigured async resolver must fail closed on both paths without an unhandled rejection.
const test=require('node:test');
test('rejected resolver stays generic and leaves the process running',async()=>{
  let unhandled=0; const on=()=>unhandled++; process.on('unhandledRejection',on);
  try {
    const handle=createShiftSessionHandler(async()=>{throw Error('SYNTHETIC-RESOLVER-ERROR');},INSTANT,ZONE);
    for(const [url,body] of [['/shift','Not available'],['/shift.json','{"error":"Not available"}']]) {
      let status,text;
      handle({method:'GET',url},{writeHead(code){status=code;},end(t){text=t;}});
      assert.equal(status,500); assert.equal(text,body);
    }
    await new Promise(resolve=>setImmediate(resolve));
    await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(unhandled,0);
  } finally { process.off('unhandledRejection',on); }
});
test('a throwing response object does not escape the handler',()=>{
  const i=input(0),cur={input:i,principal:{tenant:i.tenant,active:true,role:'supervisor'}};
  const handle=createShiftSessionHandler(()=>cur,INSTANT,ZONE);
  let heads=0;
  assert.doesNotThrow(()=>handle({method:'GET',url:'/shift'},{writeHead(){ heads++; if(heads===1) throw Error('socket gone'); },end(){}}));
  assert.equal(heads,2);
});

test('the session clock is sampled at each page request',()=>{
  const i=input(0),cur={input:i,principal:{tenant:i.tenant,active:true,role:'supervisor'}};
  let now=INSTANT;
  const handler=createShiftSessionHandler(()=>cur,()=>now,ZONE);
  assert.equal(withoutGuard(call(handler).body),expectedPage(i,cur.principal));
  now+=3600000;
  assert.equal(withoutGuard(call(handler).body),expectedPage(i,cur.principal,now));
});
test('invalid download queries retain generic JSON errors',()=>{
  const handler=createShiftSessionHandler(()=>assert.fail('unexpected resolution'),INSTANT);
  jsonFailed(call(handler,{url:'/shift.json?'}),404);
});

function withoutGuard(html) {
  return html.replace('<style>details:not([data-confirmed]) > p{display:none}</style>','').replace(/<script>[^<]*<\/script>/,'');
}

test('discard old shift evidence before history restore and reload only on persisted show',()=>{
  const i=input(0),p={tenant:i.tenant,active:true,role:'supervisor'};
  const html=renderSession(i,p,INSTANT,ZONE);
  const script=html.match(/<script>([^<]*)<\/script>/);
  assert.ok(script && script.index<html.indexOf('<header>'));
  const events={},actions=[];
  require('node:vm').runInNewContext(script[1],{
    addEventListener:(name,handler)=>{events[name]=handler;},
    document:{documentElement:{replaceChildren:()=>actions.push('clear')}},
    location:{reload:()=>actions.push('reload')}
  });
  events.pageshow({persisted:false});
  assert.deepEqual(actions,[]);
  events.pagehide({persisted:true});
  assert.deepEqual(actions,['clear']);
  events.pageshow({persisted:true});
  assert.deepEqual(actions,['clear','reload']);
});
