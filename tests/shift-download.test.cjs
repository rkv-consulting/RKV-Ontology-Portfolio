'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {evidence}=require('../lab/shift.cjs');
const {createDownloadHandler}=require('../lab/shift-download.cjs');

// In-process only: the handler is called with plain request and response
// objects, so no port is opened and nothing leaves the process.
function call(handler,{method='GET',url='/shift.json',headers={}}={}) {
  const out={status:0,headers:null,body:null,writes:0};
  handler({method,url,headers,resume(){}},{
    writeHead(status,h){ out.writes++; out.status=status; out.headers=Object.fromEntries(Object.entries(h).map(([k,v])=>[k.toLowerCase(),String(v)])); },
    end(body){ out.body=String(body); }
  });
  assert.equal(out.writes,1,'exactly one response head');
  return out;
}

const tenants=Array.from({length:40},(_,i)=>'demo-'+i);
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
  'if-modified-since':'Thu, 01 Jan 1970 00:00:00 GMT','cache-control':'max-age=999','accept':'text/html'};
const GENERIC=/^\{"error":"(Not found|Method not allowed|Not available)"\}$/;

function safeHeaders(r) {
  assert.equal(r.headers['cache-control'],'private, no-store');
  assert.equal(r.headers['x-content-type-options'],'nosniff');
  assert.equal(r.headers['content-type'],'application/json; charset=utf-8');
  assert.equal(Number(r.headers['content-length']),Buffer.byteLength(r.body));
  for(const h of ['etag','last-modified','set-cookie','access-control-allow-origin']) assert.equal(r.headers[h],undefined,h);
}
function ok(r,expected) {
  assert.equal(r.status,200); safeHeaders(r);
  assert.equal(r.headers['content-disposition'],'attachment; filename="shift.json"');
  assert.deepEqual(JSON.parse(r.body),expected);
  assert.doesNotMatch(r.body,/FOREIGN|"counts"|"excluded"|"scope"/);
}
function failed(r,status) {
  assert.equal(r.status,status); safeHeaders(r);
  assert.equal(r.headers['content-disposition'],undefined);
  assert.match(r.body,GENERIC);
}

// The full invariant suite for one handler factory. Returns body digests.
function verify(factory,digest) {
  let calls=0,checks=0,cur;
  const handler=factory(()=>{ calls++; return cur; });
  for(const i of tenants.keys()) {
    const tenant=tenants[i],data=input(i);
    // Reused roles: one principal object is mutated between requests.
    const p={tenant,active:true,role:'supervisor'};
    cur={input:data,principal:p};
    for(const role of [...ROLES,...ROLES.slice().reverse()]) {
      p.role=role; const before=calls;
      const r=call(handler);
      assert.equal(calls,before+1,'resolveCurrent once per valid request');
      ok(r,evidence(data,p));
      assert.deepEqual(JSON.parse(r.body).groups.map(g=>g.name),GROUPS[role]);
      digest.update(r.body); checks++;
      // Spoofed identity, scope and conditional headers change nothing: no 304.
      const s=call(handler,{headers:SPOOF});
      assert.equal(s.status,200,'conditional or spoofed request must not alter the response');
      assert.equal(s.body,r.body); checks++;
    }
    // Unknown role sees nothing.
    p.role='commerce-case-analyst-x'; failed(call(handler),403); checks++;
    // Revocation on the same object takes effect on the next request, and restore works.
    p.role='supervisor'; call(handler);
    p.active=false; failed(call(handler),403); checks++;
    p.active='true'; failed(call(handler),403); checks++;
    p.active=true; assert.equal(call(handler).status,200); checks++;
    // Tenant change: the resolver now serves another tenant's data.
    const j=(i+7)%tenants.length;
    cur={input:input(j),principal:p}; failed(call(handler),403); checks++;
    cur={input:input(j),principal:{tenant:tenants[j],active:true,role:'property-coordinator'}};
    const t=call(handler); ok(t,evidence(input(j),cur.principal));
    assert.match(t.body,new RegExp('"PROP-'+j+'"')); assert.doesNotMatch(t.body,new RegExp('"PROP-'+i+'"')); checks++;
    cur={input:data,principal:p};
    // Request shape errors never reach the resolver.
    const before=calls;
    for(const url of ['/shift.json?role=supervisor','/shift.json?','/shift.json/','/SHIFT.JSON','/shift.json#x','/','//shift.json','/shift.json%3Frole=x','/shift.html'])
      { failed(call(handler,{url,headers:SPOOF}),404); checks++; }
    for(const method of ['POST','PUT','DELETE','HEAD','OPTIONS','PATCH','get'])
      { const r=call(handler,{method}); failed(r,405); assert.equal(r.headers.allow,'GET'); checks++; }
    assert.equal(calls,before,'invalid requests must not call resolveCurrent');
  }
  // Errors stay generic: no message, stack or input detail leaks.
  const secret='SECRET-DETAIL-'+Math.random();
  const bad=[()=>{ throw Error(secret); },()=>null,()=>undefined,()=>secret,()=>Promise.resolve(cur),
    ()=>({input:{tenant:'demo-0',scope:'other'},principal:{tenant:'demo-0',active:true,role:'supervisor'}}),
    ()=>({input:{...input(0),extra:secret},principal:{tenant:'demo-0',active:true,role:'supervisor'}}),
    ()=>({input:input(0)}),()=>({principal:{tenant:'demo-0',active:true,role:'supervisor'}})];
  const statuses=[];
  for(const resolver of bad) {
    const r=call(factory(resolver)); statuses.push(r.status);
    assert.ok(r.status===403||r.status===500); failed(r,r.status);
    assert.doesNotMatch(r.body,new RegExp(secret+'|stack|Error|scope|tenant')); checks++;
  }
  assert.throws(()=>factory('not a function'),TypeError);
  return {checks,calls,statuses};
}

// Failing controls: each breaks one property the suite must catch.
const HEAD={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':'application/json; charset=utf-8'};
const controls={
  // Resolves once at creation, so later role, revocation and tenant changes are missed.
  cachedOnce:resolve=>{ let once; return createDownloadHandler(()=>once??=resolve()); },
  // Lets a request header choose the role.
  trustsSpoofedHeader:resolve=>(req,res)=>createDownloadHandler(()=>{ const c=resolve();
    return req.headers['x-role']?{...c,principal:{...c.principal,role:req.headers['x-role']}}:c; })(req,res),
  // Confirms a cached copy on If-None-Match.
  answers304:resolve=>{ const h=createDownloadHandler(resolve);
    return (req,res)=>req.headers['if-none-match']?(res.writeHead(304,{...HEAD,'Content-Length':0}),res.end('')):h(req,res); },
  // Ignores the query string instead of refusing it.
  allowsQuery:resolve=>{ const h=createDownloadHandler(resolve); return (req,res)=>h({...req,url:req.url.split('?')[0]},res); },
  // Echoes the internal error message.
  leaksErrors:resolve=>(req,res)=>{ let status=200,body,extra={'Content-Disposition':'attachment; filename="shift.json"'};
    if(req.url!=='/shift.json') return createDownloadHandler(resolve)(req,res);
    if(req.method!=='GET') return createDownloadHandler(resolve)(req,res);
    try{ const c=resolve(); body=JSON.stringify(evidence(c.input,c.principal)); }
    catch(e){ status=e?.message==='Access denied'?403:500; extra={}; body=JSON.stringify({error:String(e?.message)}); }
    res.writeHead(status,{...HEAD,...extra,'Content-Length':Buffer.byteLength(body)}); res.end(body); }
};

const digest=createHash('sha256');
const result=verify(createDownloadHandler,digest);
let caught=0;
const reasons={};
for(const [name,control] of Object.entries(controls)) {
  assert.throws(()=>verify(control,createHash('sha256')),e=>{ assert.ok(e instanceof assert.AssertionError,name); reasons[name]=e.message.split('\n')[0]; return true; }); caught++;
}
assert.equal(caught,5);
console.log(JSON.stringify({checks:result.checks,resolverCalls:result.calls,errorStatuses:result.statuses,
  controlsCaught:caught,reasons,tenants:tenants.length,roles:ROLES.length,digest:digest.digest('hex')}));

// A misconfigured async resolver must fail closed without an unhandled rejection.
require('node:test')('rejected resolver stays generic and leaves the process running',async()=>{
  const handle=createDownloadHandler(async()=>{throw Error('SYNTHETIC-RESOLVER-ERROR');});
  let status,body;
  handle({method:'GET',url:'/shift.json'},{
    writeHead(code){status=code;},end(text){body=text;}
  });
  assert.equal(status,500);
  assert.equal(body,'{"error":"Not available"}');
  await new Promise(resolve=>setImmediate(resolve));
});
