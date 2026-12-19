'use strict';
const {evidence}=require('./shift.cjs');

// Synthetic, offline download of scoped shift evidence as a Node HTTP request
// handler. It never listens. The trusted server-side resolveCurrent() supplies
// {input,principal} and is called afresh, synchronously, for every valid
// request, so role, tenant and revocation changes apply at once. Nothing in the
// request (headers, cookies, query, body) can choose scope or role, and no
// validators are sent or honoured, so a stale copy is never confirmed with 304.
const PATH='/shift.json';
const BASE=Object.freeze({
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff',
  'Content-Type':'application/json; charset=utf-8'
});
const FAIL={
  404:'{"error":"Not found"}',
  405:'{"error":"Method not allowed"}',
  403:'{"error":"Not available"}',
  500:'{"error":"Not available"}'
};

function send(res,status,body,extra) {
  res.writeHead(status,{...BASE,...extra,'Content-Length':Buffer.byteLength(body)});
  res.end(body);
}
const fail=(res,status,extra)=>send(res,status,FAIL[status],extra);

function createDownloadHandler(resolveCurrent) {
  if(typeof resolveCurrent!=='function') throw new TypeError('resolveCurrent must be a function');
  return function handleDownload(req,res) {
    try { if(typeof req.resume==='function') req.resume(); } catch {}
    if(req.url!==PATH) return fail(res,404);
    if(req.method!=='GET') return fail(res,405,{Allow:'GET'});
    let current;
    try {
      current=resolveCurrent();
      if(current===null||typeof current!=='object') return fail(res,500);
      if(typeof current.then==='function') {
        // Refuse async resolution and consume any rejection without exposing it.
        Promise.resolve(current).catch(()=>{});
        return fail(res,500);
      }
    } catch { return fail(res,500); }
    let body;
    try {
      body=JSON.stringify(evidence(current.input,current.principal));
    } catch(err) {
      return fail(res,err?.constructor===Error&&err.message==='Access denied'?403:500);
    }
    send(res,200,body,{'Content-Disposition':'attachment; filename="shift.json"'});
  };
}

module.exports={createDownloadHandler,PATH};
