'use strict';
const assert=require('node:assert/strict');
const vm=require('node:vm');
const test=require('node:test');
const {evidence,renderSession,scopeKey}=require('../lab/shift.cjs');
const {createShiftSessionHandler,ACCESS}=require('../lab/shift-session.cjs');

// A page left open after a role downgrade, tenant switch or revocation. The
// page's own guard script runs in a VM against a minimal fake DOM, and its
// fetch is answered in-process by the real session handler: no browser, no
// port, no network.
const INSTANT=Date.parse('2026-12-18T14:00:00Z'),ZONE='America/New_York';
const tenants=Array.from({length:12},(_,i)=>'demo-'+i);
function input(i,extra=false) {
  const tenant=tenants[i];
  const orders=[{tenant,id:'ORD-'+i,lines:[{lineId:'L1',qty:8,coveredQty:6,reversedQty:0}]}];
  if(extra) orders.push({tenant,id:'ORD-NEW-'+i,lines:[{lineId:'L1',qty:3,coveredQty:0,reversedQty:0}]});
  return {tenant,scope:'demo',commerce:{orders},
    fieldService:{slots:[{tenant,id:'AM',capacity:1}],requests:[{tenant,id:'VISIT-'+i,slotId:'AM',eligible:true,declined:false}]},
    property:{requests:[{tenant,id:'PROP-'+i,unit:'U'+i,category:'heating',urgent:true}]},
    manufacturing:{lots:[{tenant,id:'LOT-'+i,sku:'A',quality:'hold'}],inventory:[{tenant,sku:'A',onHand:20}],
      reservations:[{tenant,id:'RES-'+i,sku:'A',lotId:'LOT-'+i,qty:4}]}};
}
function call(handler,{method='GET',url='/shift',headers={}}={}) {
  const out={status:0,headers:null,body:null,writes:0};
  handler({method,url,headers,resume(){}},{
    writeHead(status,h){ out.writes++; out.status=status; out.headers=Object.fromEntries(Object.entries(h).map(([k,v])=>[k.toLowerCase(),String(v)])); },
    end(body){ out.body=String(body); }
  });
  assert.equal(out.writes,1,'exactly one response head');
  return out;
}
const settle=async()=>{ for(let n=0;n<6;n++) await new Promise(r=>setImmediate(r)); };
const scriptOf=html=>{ const m=html.match(/<script>([^<]*)<\/script>/); assert.ok(m,'guard script'); return m[1]; };

// Minimal fake DOM: rows are <details> with a <summary> and an inner <b>.
function mount(html,fetchImpl) {
  const refs=[...html.matchAll(/<li><details><summary><b>([^<]*)<\/b>/g)].map(m=>m[1]);
  assert.ok(refs.length>0,'rows rendered');
  const listeners={},stats={fetches:[],timers:0,reloads:0,cleared:0,focused:null,toggles:0};
  const main={children:[],replaceChildren(...n){ this.children=n; },prepend(n){ this.children=[n,...this.children]; }};
  const rows=refs.map(ref=>{
    const d={tagName:'DETAILS',ref,attrs:{},_open:false,
      get open(){ return this._open; },
      set open(v){ v=!!v; if(v===this._open) return; this._open=v; stats.toggles++; setImmediate(()=>fire('toggle',{target:d})); },
      setAttribute(k,v){ this.attrs[k]=String(v); },removeAttribute(k){ delete this.attrs[k]; }};
    const summary={tagName:'SUMMARY',parentElement:d,closest:s=>s==='summary'?summary:null};
    d.summary=summary; d.bold={tagName:'B',parentElement:summary,closest:s=>s==='summary'?summary:null};
    return d;
  });
  main.children=[...rows];
  const document={visibilityState:'visible',querySelector:s=>s==='main'?main:s==='h1 + p'?{remove(){stats.labelRemoved=true;}}:null,
    documentElement:{replaceChildren(){ stats.cleared++; main.children=[]; }},
    createElement:tag=>({tagName:tag.toUpperCase(),attrs:{},textContent:'',tabIndex:0,
      setAttribute(k,v){ this.attrs[k]=String(v); },focus(){ stats.focused=this; }})};
  function fire(name,event) {
    let prevented=false;
    const e={...event,preventDefault(){ prevented=true; }};
    for(const h of listeners[name]||[]) h(e);
    return prevented;
  }
  const timer=()=>{ stats.timers++; return 0; };
  vm.runInNewContext(scriptOf(html),{
    addEventListener:(name,h)=>(listeners[name]??=[]).push(h),
    document,location:{reload:()=>stats.reloads++},Set,Promise,JSON,
    AbortSignal:{timeout:ms=>({timeoutMs:ms})},
    fetch:(url,options)=>{ stats.fetches.push({url,options}); return fetchImpl(url,options); },
    setTimeout:timer,setInterval:timer,requestAnimationFrame:timer,queueMicrotask:timer
  });
  // A click on a summary, as a mouse (detail 1) or Enter/Space (detail 0)
  // produces; if not prevented the browser toggles the row.
  const activate=(row,detail)=>{ if(!fire('click',{target:detail?row.bold:row.summary,detail})) row.open=!row.open; };
  return {rows,main,stats,listeners,document,
    download:()=>fire('click',{target:{closest:s=>s==='a[download]'?{}:null}}),
    mouse:row=>activate(row,1),keyboard:row=>activate(row,0),
    // Opening without a click, as find-in-page or assistive technology may.
    native:row=>{ row.open=true; },
    visibility(state){ document.visibilityState=state; fire('visibilitychange',{}); },
    open:()=>main.children.filter(n=>n.tagName==='DETAILS'&&n.open).map(n=>n.ref),
    hasRows:()=>main.children.some(n=>n.tagName==='DETAILS'),
    alert:()=>main.children.find(n=>n.attrs?.role==='alert')};
}
// Response-like view of the in-process handler.
const viaHandler=handler=>async url=>{
  const r=call(handler,{url});
  return {ok:r.status>=200&&r.status<300,status:r.status,json:async()=>JSON.parse(r.body)};
};

const TRANSITIONS={
  unchanged:()=>{},
  downgrade:s=>{ s.cur.principal.role='property-coordinator'; },
  widen:s=>{ s.cur.principal.role='supervisor'; },
  tenantSwitch:s=>{ const j=(s.i+5)%tenants.length; s.cur={input:input(j),principal:{tenant:tenants[j],active:true,role:s.cur.principal.role}}; },
  revoke:s=>{ s.cur.principal.active=false; },
  rowsChanged:s=>{ s.cur.input=input(s.i,true); },
  serverThrows:s=>{ s.resolver=()=>{ throw Error('SYNTHETIC-SECRET'); }; },
  asyncResolver:s=>{ s.resolver=async()=>s.cur; },
  network:s=>{ s.transport=async()=>{ throw TypeError('Failed to fetch'); }; },
  malformed:s=>{ s.transport=async()=>({ok:true,status:200,json:async()=>{ throw SyntaxError('bad'); }}); },
  nullBody:s=>{ s.transport=async()=>({ok:true,status:200,json:async()=>null}); }
};
const ALLOWED=new Set(['unchanged']);
const startRole=name=>name==='widen'?'field-dispatcher':'supervisor';

// The full suite for one (render, handler, script) combination. Returns counts.
function verify({transform=s=>s,wrap=h=>h}={}) {
  return (async()=>{
    const counts={scenarios:0,opened:0,stale:0,gestures:0,fetches:0};
    const build=s=>{
      const handler=wrap(createShiftSessionHandler(()=>s.resolver(),INSTANT,ZONE));
      const page=call(handler); assert.equal(page.status,200);
      const html=page.body.replace(scriptOf(page.body),()=>transform(scriptOf(page.body)));
      return mount(html,(u,o)=>s.transport?s.transport(u,o):viaHandler(handler)(u,o));
    };
    for(const i of tenants.keys()) for(const [name,change] of Object.entries(TRANSITIONS)) for(const gesture of ['mouse','keyboard','native']) {
      const s={i,cur:{input:input(i),principal:{tenant:tenants[i],active:true,role:startRole(name)}}};
      s.resolver=()=>s.cur;
      const p=build(s);
      const row=p.rows[i%p.rows.length];
      assert.ok(p.hasRows()&&p.open().length===0,'page starts with closed rows');
      change(s);
      p[gesture](row); counts.gestures++;
      if(gesture!=='native') assert.equal(row.open,false,'no disclosure before the server answers');
      await settle();
      assert.equal(p.stats.fetches.length,1,'one fresh check per expansion');
      const f=p.stats.fetches[0];
      assert.equal(f.url,ACCESS); assert.equal(f.options.cache,'no-store'); assert.equal(f.options.credentials,'same-origin');
      assert.equal(row.attrs['aria-busy'],undefined,'busy state cleared');
      if(!ALLOWED.has(name)) {
        assert.equal(p.stats.labelRemoved,true);
        assert.equal(row.attrs['data-confirmed'],undefined);
      }
      if(ALLOWED.has(name)) {
        assert.deepEqual(p.open(),[row.ref],name+'/'+gesture+': current scope opens the row');
        assert.equal(row.attrs['data-confirmed'],'');
        assert.equal(p.alert(),undefined); counts.opened++;
        // Closing needs no check.
        p.mouse(row); await settle();
        assert.deepEqual(p.open(),[]); assert.equal(p.stats.fetches.length,1);
      } else {
        assert.deepEqual(p.open(),[],name+'/'+gesture+': stale row must not open');
        assert.equal(p.hasRows(),false,name+'/'+gesture+': stale rows cleared');
        const note=p.alert(); assert.ok(note,name+': announced');
        assert.equal(p.stats.focused,note); assert.equal(note.tabIndex,-1);
        assert.doesNotMatch(note.textContent,/SYNTHETIC|ORD-|VISIT-|PROP-|LOT-|tenant|role/);
        // Dead page: later gestures on detached rows neither open nor ask.
        for(const g of ['mouse','keyboard']) { p[g](p.rows[0]); p[g](row); }
        await settle();
        assert.ok(p.rows.every(r=>!r.open)); assert.equal(p.stats.fetches.length,1);
        counts.stale++;
      }
      assert.equal(p.stats.timers,0,'no timers or polling'); assert.equal(p.stats.reloads,0);
      counts.fetches+=p.stats.fetches.length; counts.scenarios++;
    }
    // Tab hiding clears evidence, even mid-check, and return reauthorizes by reload.
    for(const i of tenants.keys()) {
      const s={i,cur:{input:input(i),principal:{tenant:tenants[i],active:true,role:'supervisor'}}};
      s.resolver=()=>s.cur;
      const p=build(s);
      p.visibility('visible'); assert.equal(p.stats.reloads,0,'no reload without a prior hide');
      p.mouse(p.rows[0]); await settle(); assert.deepEqual(p.open(),[p.rows[0].ref]);
      p.keyboard(p.rows[1]);
      p.visibility('hidden');
      assert.equal(p.stats.labelRemoved,true); assert.equal(p.hasRows(),false,'rows cleared on hide'); assert.equal(p.main.children.length,0);
      await settle();
      assert.ok(!p.rows[1].open,'answer arriving after hide is ignored'); assert.equal(p.main.children.length,0);
      p.mouse(p.rows[2]); await settle(); assert.ok(!p.rows[2].open); assert.equal(p.stats.fetches.length,2);
      p.visibility('visible'); assert.equal(p.stats.reloads,1,'reauthorize on return');
      assert.equal(p.stats.timers,0); counts.scenarios++;
    }
    // One check at a time: a second activation during a check is held closed.
    {
      const s={i:0,cur:{input:input(0),principal:{tenant:tenants[0],active:true,role:'supervisor'}}};
      s.resolver=()=>s.cur;
      const p=build(s);
      p.mouse(p.rows[0]); p.keyboard(p.rows[1]); p.mouse(p.rows[2]);
      assert.equal(p.rows[0].attrs['aria-busy'],'true');
      await settle();
      assert.deepEqual(p.open(),[p.rows[0].ref]); assert.equal(p.stats.fetches.length,1);
      counts.scenarios++;
    }
    return counts;
  })();
}

// Failing controls: each removes one property the suite must catch.
const edit=(from,to)=>script=>{ assert.ok(script.includes(from),'control applies: '+from); return script.split(from).join(to); };
const OLD_GUARD=`
addEventListener('pagehide', () => document.documentElement.replaceChildren());
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
`;
const controls={
  previousRevision:()=>OLD_GUARD,
  failsOpen:edit('} catch { return false; }','} catch { return true; }'),
  ignoresScope:edit('body.key === KEY','true'),
  keepsStaleRows:edit('main.replaceChildren(note)','main.prepend(note)'),
  keepsRowsWhenHidden:edit('if (main) main.replaceChildren();',''),
  noReturnCheck:edit('} else if (hidden) location.reload();','}'),
  polls:s=>s+"setInterval(() => current(), 30000);\n"
};
const serverControls={
  // Pins the access answer when the page is served and replays it later.
  pinsAccess:h=>{ let pinned; return (req,res)=>{
    if(req.url==='/shift') pinned=call(h,{url:ACCESS});
    if(req.url!==ACCESS) return h(req,res);
    res.writeHead(pinned.status,pinned.headers); res.end(pinned.body); }; }
};

test('access endpoint returns only the current scope key and fails generically',()=>{
  const SPOOF={'x-role':'supervisor','x-tenant':'demo-1',cookie:'role=supervisor','if-none-match':'*'};
  let calls=0,cur;
  const handler=createShiftSessionHandler(()=>{ calls++; return cur; },INSTANT,ZONE);
  for(const i of tenants.keys()) for(const role of ['supervisor','commerce-case-analyst','field-dispatcher','property-coordinator','quality-planner']) {
    cur={input:input(i),principal:{tenant:tenants[i],active:true,role}};
    const before=calls,r=call(handler,{url:ACCESS,headers:SPOOF});
    assert.equal(calls,before+1);
    assert.equal(r.status,200);
    assert.equal(r.headers['cache-control'],'private, no-store'); assert.equal(r.headers['x-content-type-options'],'nosniff');
    assert.equal(r.headers['content-type'],'application/json; charset=utf-8');
    assert.equal(Number(r.headers['content-length']),Buffer.byteLength(r.body));
    for(const h of ['etag','last-modified','set-cookie','access-control-allow-origin','content-disposition']) assert.equal(r.headers[h],undefined);
    assert.deepEqual(JSON.parse(r.body),{key:scopeKey(evidence(cur.input,cur.principal))});
    assert.match(renderSession(cur.input,cur.principal,INSTANT,ZONE),new RegExp('const KEY="'+JSON.parse(r.body).key+'";'));
  }
  const before=calls;
  for(const url of [ACCESS+'?role=supervisor',ACCESS+'?',ACCESS+'/','/shift/ACCESS']) assert.equal(call(handler,{url}).status,404);
  for(const method of ['POST','HEAD','PUT','get']) { const r=call(handler,{method,url:ACCESS}); assert.equal(r.status,405); assert.equal(r.headers.allow,'GET'); }
  assert.equal(calls,before,'invalid requests do not resolve');
  cur.principal.active=false; assert.deepEqual([call(handler,{url:ACCESS}).status,call(handler,{url:ACCESS}).body],[403,'{"error":"Not available"}']);
  for(const resolver of [()=>{ throw Error('SYNTHETIC-SECRET'); },()=>null,()=>Promise.reject(Error('SYNTHETIC-SECRET')),()=>({input:input(0)})]) {
    const r=call(createShiftSessionHandler(resolver,INSTANT,ZONE),{url:ACCESS});
    assert.ok(r.status===403||r.status===500); assert.equal(r.body,'{"error":"Not available"}');
  }
});

test('stale disclosure is blocked on expansion and failing controls are caught',async()=>{
  const counts=await verify();
  const reasons={};
  const expectCaught=async(name,options)=>{
    let error;
    try { await verify(options); } catch(e) { error=e; }
    assert.ok(error,'control not caught: '+name);
    assert.ok(error instanceof assert.AssertionError,name+': '+error);
    reasons[name]=error.message.split('\n')[0];
  };
  for(const [name,transform] of Object.entries(controls)) await expectCaught(name,{transform});
  for(const [name,wrap] of Object.entries(serverControls)) await expectCaught(name,{wrap});
  assert.equal(Object.keys(reasons).length,Object.keys(controls).length+Object.keys(serverControls).length);
  console.log(JSON.stringify({...counts,tenants:tenants.length,transitions:Object.keys(TRANSITIONS).length,controlsCaught:Object.keys(reasons).length,reasons}));
});

test('mask details before authorization and clear the view without canceling a download',async()=>{
  const data=input(0),principal={tenant:data.tenant,active:true,role:'supervisor'};
  const html=renderSession(data,principal,INSTANT,ZONE);
  assert.ok(html.includes('details:not([data-confirmed]) > p{display:none}'));
  const reply=Promise.withResolvers();
  const page=mount(html,()=>reply.promise);
  page.mouse(page.rows[0]);
  assert.equal(page.stats.fetches.length,1);
  assert.equal(page.download(),false);
  assert.equal(page.stats.labelRemoved,true);
  assert.equal(page.hasRows(),false);
  assert.equal(page.stats.focused,page.alert());
  reply.resolve({ok:true,json:async()=>({key:scopeKey(evidence(data,principal))})});
  await settle();
  assert.equal(page.rows[0].open,false);
  assert.equal(page.hasRows(),false);
});
