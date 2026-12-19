'use strict';
const {evidence,renderSession,scopeKey}=require('./shift.cjs');
const {createDownloadHandler,PATH:DOWNLOAD}=require('./shift-download.cjs');

// Synthetic, offline shift session as a Node HTTP request handler. It never
// listens. GET /shift serves the existing shift.render design with the download
// link pointing at /shift.json instead of an inline data URI, so the page holds
// no encoded copy of the evidence. /shift.json is served by
// createDownloadHandler. The trusted server-side resolveCurrent() is called
// afresh, synchronously, for every valid request to either path, so a role,
// tenant or revocation change between viewing the page and downloading applies
// at once. Nothing in the request chooses scope or role, no validators are sent
// or honoured, and errors are generic. GET /shift/access answers the open
// page's guard with only the current scope key, resolved afresh the same way.
const PAGE='/shift';
const ACCESS='/shift/access';
const BASE=Object.freeze({
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff'
});
const HTML='text/html; charset=utf-8';
const TEXT='text/plain; charset=utf-8';
const FAIL={404:'Not found',405:'Method not allowed',403:'Not available',500:'Not available'};

function send(res,status,type,body,extra) {
  res.writeHead(status,{...BASE,'Content-Type':type,...extra,'Content-Length':Buffer.byteLength(body)});
  res.end(body);
}
const fail=(res,status,extra)=>send(res,status,TEXT,FAIL[status],extra);
const JSON_TYPE='application/json; charset=utf-8';
const JSON_FAIL={404:'{"error":"Not found"}',405:'{"error":"Method not allowed"}',403:'{"error":"Not available"}',500:'{"error":"Not available"}'};
const jsonFail=(res,status,extra)=>send(res,status,JSON_TYPE,JSON_FAIL[status],extra);
// Synchronous trusted resolution, or undefined after answering with a failure.
function resolveOrFail(resolveCurrent,res,failWith) {
  try {
    const current=resolveCurrent();
    if(current===null||typeof current!=='object') return void failWith(res,500);
    if(typeof current.then==='function') {
      // Refuse async resolution and consume any rejection without exposing it.
      Promise.resolve(current).catch(()=>{});
      return void failWith(res,500);
    }
    return current;
  } catch { return void failWith(res,500); }
}
function access(resolveCurrent,req,res) {
  try { if(typeof req.resume==='function') req.resume(); } catch {}
  if(req.url!==ACCESS) return jsonFail(res,404);
  if(req.method!=='GET') return jsonFail(res,405,{Allow:'GET'});
  const current=resolveOrFail(resolveCurrent,res,jsonFail);
  if(!current) return;
  let body;
  try { body=JSON.stringify({key:scopeKey(evidence(current.input,current.principal))}); }
  catch(err) { return jsonFail(res,err?.constructor===Error&&err.message==='Access denied'?403:500); }
  send(res,200,JSON_TYPE,body);
}

function createShiftSessionHandler(resolveCurrent,instant,zone='UTC') {
  if(typeof resolveCurrent!=='function') throw new TypeError('resolveCurrent must be a function');
  if(typeof instant!=='function'&&!Number.isFinite(+instant)) throw new TypeError('instant must be a finite time');
  // Fails at creation, not per request, on an unknown time zone.
  new Intl.DateTimeFormat('en-US',{timeZone:zone});
  const download=createDownloadHandler(resolveCurrent);
  return function handleShiftSession(req,res) {
    try {
      if(req.url===DOWNLOAD||req.url.startsWith(DOWNLOAD+'?')) return download(req,res);
      if(req.url===ACCESS||req.url.startsWith(ACCESS+'?')) return access(resolveCurrent,req,res);
      try { if(typeof req.resume==='function') req.resume(); } catch {}
      if(req.url!==PAGE) return fail(res,404);
      if(req.method!=='GET') return fail(res,405,{Allow:'GET'});
      const current=resolveOrFail(resolveCurrent,res,fail);
      if(!current) return;
      let body;
      try {
        const at=typeof instant==='function'?instant():instant;
        body=renderSession(current.input,current.principal,at,zone);
      } catch(err) {
        return fail(res,err?.constructor===Error&&err.message==='Access denied'?403:500);
      }
      send(res,200,HTML,body);
    } catch {
      // Last resort: never let a handler fault escape into the server.
      try { if(!res.headersSent) fail(res,500); } catch {}
    }
  };
}

module.exports={createShiftSessionHandler,PAGE,DOWNLOAD,ACCESS};
